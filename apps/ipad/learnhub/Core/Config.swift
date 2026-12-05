import Foundation
import Security

/// App-wide settings. Launch arguments (`-name value`) override stored values, which is how the UI tests
/// point the app at the CI test server.
///   -serverURL URL        server base URL (default: the VPS)
///   -deviceName NAME      the web app's device name on the project WebSocket (default: ipad-<uuid>)
///   -resetState YES       forget the login, local caches, web data and the outbox at launch
///   -uiTestAnyInput YES   fingers draw and the Pencil's tap/select paths take fingers (XCUITest has no Pencil)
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
    /// UI tests: the old behaviour (every zoom step re-assembles the ink canvas), to compare against.
    static var inkNoRescale: Bool { defaults.bool(forKey: "inkNoRescale") }
    static var isUITest: Bool { ProcessInfo.processInfo.arguments.contains("-uiTest") }
    static var inkUploadDelay: TimeInterval {
        let v = defaults.double(forKey: "inkUploadDelay")
        return v > 0 ? v : 2
    }
    /// Application Support/learnhub: local ink, the outbox.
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
        if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data { return String(data: d, encoding: .utf8) }
        return (try? String(contentsOf: fallbackURL(host), encoding: .utf8)).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Where the token goes when the Keychain refuses it (a build without a signing identity, e.g. the CI
    /// simulator): a file in the app's sandbox, protected until first unlock.
    private static func fallbackURL(_ host: String) -> URL {
        let safe = host.replacingOccurrences(of: ":", with: "_").replacingOccurrences(of: "/", with: "_")
        return AppConfig.dataDir.appendingPathComponent("session-\(safe).token")
    }

    @discardableResult
    static func setToken(_ token: String, for host: String) -> Bool {
        SecItemDelete(query(host) as CFDictionary)
        var q = query(host)
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        if SecItemAdd(q as CFDictionary, nil) == errSecSuccess { return true }
        try? Data(token.utf8).write(to: fallbackURL(host), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return false
    }

    static func deleteToken(for host: String) {
        SecItemDelete(query(host) as CFDictionary)
        try? FileManager.default.removeItem(at: fallbackURL(host))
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
