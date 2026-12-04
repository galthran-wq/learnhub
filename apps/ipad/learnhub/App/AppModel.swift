import SwiftUI

/// App state: logged out → project list → a project's workspace.
@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable {
        case login
        case projects
        case workspace(Project, source: String?)
    }

    @Published var phase: Phase = .login
    @Published private(set) var api: API
    let outbox: Outbox
    private(set) var transport: APIOutboxTransport
    private(set) var context: ProjectContext?

    init() {
        if AppConfig.resetState {
            Keychain.deleteAll()
            AppConfig.wipeLocalData()
        }
        if UserDefaults.standard.bool(forKey: "resetLayout") { UserDefaults.standard.removeObject(forKey: "layouts") }
        let base = AppConfig.serverURL
        let a = API(base: base, token: Keychain.token(for: base.hostKey), device: AppConfig.deviceName)
        let t = APIOutboxTransport(api: a)
        api = a
        transport = t
        outbox = Outbox(dir: AppConfig.dataDir.appendingPathComponent("outbox", isDirectory: true))
        outbox.transport = t
        if a.token != nil { phase = .projects }
        NotificationCenter.default.addObserver(forName: Outbox.changed, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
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
        phase = .projects
    }

    func logout(keepOutbox: Bool = false) {
        let old = api
        context?.stop()
        context = nil
        Task { if !keepOutbox { await old.logout() } }
        Keychain.deleteToken(for: old.base.hostKey)
        api = API(base: old.base, token: nil, device: old.device)
        if !keepOutbox { outbox.clear() }
        WebPanelController.clearCookies {}
        phase = .login
    }

    func enter(_ project: Project, source: String?, sources: [Source]) {
        context?.stop()
        let c = ProjectContext(api: api, project: project, outbox: outbox, transport: transport)
        c.setSources(sources)
        context = c
        UserDefaults.standard.set(project.id, forKey: "lastProject")
        phase = .workspace(project, source: source)
    }

    func closeWorkspace() {
        context = nil
        phase = .projects
    }
}
