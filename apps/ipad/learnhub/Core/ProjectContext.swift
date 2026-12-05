import Foundation

/// What the ink layers of one project need: the API, the shared outbox and its transport (file versions), and the
/// project's local directory (Application Support/learnhub/projects/<id>, laid out like the workspace).
@MainActor
final class ProjectContext {
    let api: API
    let project: String
    let outbox: Outbox
    let transport: APIOutboxTransport

    init(api: API, project: String, outbox: Outbox, transport: APIOutboxTransport) {
        self.api = api
        self.project = project
        self.outbox = outbox
        self.transport = transport
    }

    var projectDir: URL {
        let d = AppConfig.dataDir.appendingPathComponent("projects", isDirectory: true).appendingPathComponent(project, isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    /// Whether a write of `path` is still waiting in the outbox.
    func pending(_ path: String) -> Bool { !outbox.pending(project: project, path: path).isEmpty }
}
