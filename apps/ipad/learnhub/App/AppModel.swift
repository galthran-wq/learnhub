import SwiftUI

/// App state: logged out (native login) → the web app, full screen (decision 0023).
@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable {
        case login
        case shell
    }

    @Published var phase: Phase = .login
    /// The web app is in full screen (the status bar hides).
    @Published var fullscreen = false
    @Published private(set) var api: API
    let outbox: Outbox
    private(set) var transport: APIOutboxTransport

    init() {
        if AppConfig.resetState {
            Keychain.deleteAll()
            AppConfig.wipeLocalData()
        }
        let base = AppConfig.serverURL
        let a = API(base: base, token: Keychain.token(for: base.hostKey), device: AppConfig.deviceName)
        let t = APIOutboxTransport(api: a)
        api = a
        transport = t
        outbox = Outbox(dir: AppConfig.dataDir.appendingPathComponent("outbox", isDirectory: true))
        outbox.transport = t
        if a.token != nil { phase = .shell }
        NotificationCenter.default.addObserver(forName: Outbox.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.outbox.blocked, self.phase != .login else { return }
                // the token was revoked: back to the login screen (queued writes wait and resume after login)
                self.logout(keepOutbox: true)
            }
        }
        if api.token != nil { outbox.kick() }
    }

    func login(server: String, password: String, totp: String) async throws {
        var s = server.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.contains("://") { s = "https://" + s }
        guard let url = URL(string: s), url.host != nil else { throw APIError(status: 0, message: "Server address is not a URL") }
        let fresh = API(base: url, token: nil, device: AppConfig.deviceName)
        let token = try await fresh.deviceLogin(password: password, totp: totp, name: "iPad (\(AppConfig.deviceName))")
        AppConfig.setServerURL(url.absoluteString)
        Keychain.setToken(token, for: url.hostKey)
        api = fresh
        transport = APIOutboxTransport(api: fresh)
        outbox.transport = transport
        outbox.resume()
        phase = .shell
    }

    /// `revoke`: the web app has already ended the session on the server (its own Log out) or it is gone (401).
    func logout(keepOutbox: Bool = false, revoke: Bool = true) {
        let old = api
        Task { if revoke && !keepOutbox { await old.logout() } }
        Keychain.deleteToken(for: old.base.hostKey)
        api = API(base: old.base, token: nil, device: old.device)
        if !keepOutbox { outbox.clear() }
        ShellViewController.clearWebData {}
        fullscreen = false
        phase = .login
    }
}
