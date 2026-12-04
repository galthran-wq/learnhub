import Foundation
import Security

/// App-wide settings. Launch arguments (`-name value`) override stored values, which is how the UI tests
/// point the app at the CI test server.
///   -serverURL URL        server base URL (default: the VPS)
///   -deviceName NAME      device name for the live channel (default: ipad-<uuid>)
///   -resetState YES       forget the login, local caches and the outbox at launch
///   -uiTestAnyInput YES   fingers draw on pages (XCUITest can't send Pencil touches)
///   -inkUploadDelay SEC   how long ink waits after the last stroke before it is queued for upload (default 2)
enum AppConfig {
    static let defaultServer = "https://learnhub.5.9.39.154.sslip.io"
    private static var defaults: UserDefaults { .standard }

    static var serverURL: URL {
        get { URL(string: defaults.string(forKey: "serverURL") ?? defaultServer) ?? URL(string: defaultServer)! }
    }

    static func setServerURL(_ s: String) {
        defaults.set(s.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "serverURL")
    }

    static var deviceName: String {
        if let n = defaults.string(forKey: "deviceName"), !n.isEmpty { return n }
        if let id = defaults.string(forKey: "deviceUUID") { return "ipad-\(id)" }
        let id = UUID().uuidString.lowercased().prefix(8)
        defaults.set(String(id), forKey: "deviceUUID")
        return "ipad-\(id)"
    }

    static var resetState: Bool { defaults.bool(forKey: "resetState") }
    static var anyInput: Bool { defaults.bool(forKey: "uiTestAnyInput") }
    static var isUITest: Bool { ProcessInfo.processInfo.arguments.contains("-uiTest") }
    static var inkUploadDelay: TimeInterval {
        let v = defaults.double(forKey: "inkUploadDelay")
        return v > 0 ? v : 2
    }
    /// S1 device A/B: re-rasterise ink at the on-screen magnification ("Sharp zoom ink"). Off by default.
    static var sharpZoomInk: Bool {
        get { defaults.bool(forKey: "inkScaleFix") }
        set { defaults.set(newValue, forKey: "inkScaleFix") }
    }

    /// Application Support/learnhub: PDFs by hash, local ink, the outbox.
    static var dataDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let d = base.appendingPathComponent("learnhub", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    static func wipeLocalData() {
        try? FileManager.default.removeItem(at: dataDir)
        for k in ["layouts", "lastProject", "inputMode"] { defaults.removeObject(forKey: k) }
    }
}

/// The device token lives in the Keychain (decision 0019), one item per server host.
enum Keychain {
    private static let service = "dev.learnhub.app.session"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func token(for host: String) -> String? {
        var q = query(host)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    @discardableResult
    static func setToken(_ token: String, for host: String) -> Bool {
        SecItemDelete(query(host) as CFDictionary)
        var q = query(host)
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    static func deleteToken(for host: String) {
        SecItemDelete(query(host) as CFDictionary)
    }

    static func deleteAll() {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(q as CFDictionary)
    }
}

extension URL {
    /// "host" or "host:port", the Keychain account for this server.
    var hostKey: String { (host ?? "") + (port.map { ":\($0)" } ?? "") }
}
