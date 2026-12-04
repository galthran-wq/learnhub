import AVFoundation
import Foundation

/// The audio session for a voice call in a web panel (S9, voice-mode research §5).
///
/// The chat panel runs the LiveKit JS SDK (WebRTC + getUserMedia) in its WKWebView. Before getUserMedia it sends
/// `voice_audio_session {active: true}`; the shell switches the app's audio session to `.playAndRecord` with
/// mode `.voiceChat` (which turns on the hardware echo canceller) and asks for record permission. After hang-up
/// `voice_audio_session {active: false}` restores the previous category. While active, route changes and
/// interruptions are forwarded to the panel as `voice_route_changed {reason, output}` and
/// `voice_interruption {began}` events (diagnostics).
@MainActor
final class VoiceAudio {
    static let shared = VoiceAudio()

    /// The bridge of the panel that started the call; events go there.
    private weak var owner: Bridge?
    private(set) var isActive = false
    private var saved: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?
    private var observers: [NSObjectProtocol] = []

    /// `{active: Bool}` → active. Throws `bad_request` for a missing or non-boolean `active`.
    nonisolated static func parseActive(_ payload: [String: Any]) throws -> Bool {
        guard let v = payload["active"] else { throw BridgeFailure(code: "bad_request", message: "active") }
        if type(of: v) == Bool.self, let b = v as? Bool { return b }
        // JS booleans arrive from WebKit as NSNumber booleans; refuse other numbers and strings.
        if let n = v as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() { return n.boolValue }
        throw BridgeFailure(code: "bad_request", message: "active must be a boolean")
    }

    /// The bridge handler for `voice_audio_session`.
    func handle(_ payload: [String: Any], from bridge: Bridge) async throws -> Any {
        if try Self.parseActive(payload) {
            let granted = try await activate(for: bridge)
            return ["ok": true, "granted": granted]
        }
        try deactivate()
        return ["ok": true]
    }

    /// Category options for a call: speaker by default, Bluetooth headsets (HFP) and A2DP outputs allowed.
    static var callOptions: AVAudioSession.CategoryOptions {
        var o: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP]
        // The iOS 26 SDK renamed `.allowBluetooth` to `.allowBluetoothHFP` (same raw value, back-deployed name);
        // older SDKs only have the old name.
        #if compiler(>=6.2)
        o.insert(.allowBluetoothHFP)
        #else
        o.insert(.allowBluetooth)
        #endif
        return o
    }

    func activate(for bridge: Bridge) async throws -> Bool {
        let s = AVAudioSession.sharedInstance()
        if !isActive { saved = (s.category, s.mode, s.categoryOptions) }
        do {
            try s.setCategory(.playAndRecord, mode: .voiceChat, options: Self.callOptions)
            try s.setActive(true)
        } catch {
            throw BridgeFailure(code: "audio_session", message: error.localizedDescription)
        }
        owner = bridge
        if !isActive {
            isActive = true
            observe()
        }
        return await Self.recordPermission()
    }

    func deactivate() throws {
        let s = AVAudioSession.sharedInstance()
        stopObserving()
        let wasActive = isActive
        isActive = false
        owner = nil
        guard wasActive else { return }
        let prev = saved
        saved = nil
        do {
            try s.setActive(false, options: .notifyOthersOnDeactivation)
            if let prev, prev.category != .playAndRecord {
                try s.setCategory(prev.category, mode: prev.mode, options: prev.options)
            } else {
                try s.setCategory(.ambient, mode: .default, options: [])
            }
        } catch {
            throw BridgeFailure(code: "audio_session", message: error.localizedDescription)
        }
    }

    /// Ends the call session if `bridge`'s panel started it (the page is reloading, so it can't hang up itself).
    func release(ownedBy bridge: Bridge) {
        guard isActive, owner === bridge else { return }
        try? deactivate()
    }

    /// Asks for record permission if not yet determined; true when granted.
    static func recordPermission() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .denied: return false
        default:
            return await AVAudioApplication.requestRecordPermission()
        }
    }

    // MARK: route changes and interruptions → the panel

    private func observe() {
        let nc = NotificationCenter.default
        let s = AVAudioSession.sharedInstance()
        observers.append(nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: s, queue: .main) { note in
            let raw = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue ?? 0
            let reason = Self.reasonName(raw)
            Task { @MainActor in
                let output = AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType.rawValue ?? ""
                VoiceAudio.shared.forward("voice_route_changed", ["reason": reason, "output": output])
            }
        })
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: s, queue: .main) { note in
            let raw = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue ?? 0
            let began = AVAudioSession.InterruptionType(rawValue: raw) == .began
            Task { @MainActor in
                VoiceAudio.shared.forward("voice_interruption", ["began": began])
            }
        })
    }

    private func stopObserving() {
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
    }

    private func forward(_ type: String, _ payload: [String: Any]) {
        guard isActive else { return }
        owner?.emit(type, payload)
    }

    nonisolated static func reasonName(_ raw: UInt) -> String {
        guard let r = AVAudioSession.RouteChangeReason(rawValue: raw) else { return "unknown" }
        switch r {
        case .newDeviceAvailable: return "new_device_available"
        case .oldDeviceUnavailable: return "old_device_unavailable"
        case .categoryChange: return "category_change"
        case .override: return "override"
        case .wakeFromSleep: return "wake_from_sleep"
        case .noSuitableRouteForCategory: return "no_suitable_route"
        case .routeConfigurationChange: return "route_configuration_change"
        default: return "unknown"
        }
    }
}
