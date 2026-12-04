import SwiftUI
import UniformTypeIdentifiers

@main
struct LearnhubApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView().environmentObject(model)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        switch model.phase {
        case .login:
            LoginView()
        case .projects:
            ProjectsView()
        case .workspace(let project, let source):
            if let ctx = model.context, ctx.project.id == project.id {
                WorkspaceView(ctx: ctx, source: source,
                              onExit: { model.closeWorkspace() },
                              onLogout: { model.logout() })
                    .ignoresSafeArea()
                    .id(project.id + (source ?? ""))
            } else {
                ProjectsView()
            }
        }
    }
}

struct WorkspaceView: UIViewControllerRepresentable {
    let ctx: ProjectContext
    let source: String?
    let onExit: () -> Void
    let onLogout: () -> Void

    func makeUIViewController(context: Context) -> WorkspaceViewController {
        let vc = WorkspaceViewController(ctx: ctx, source: source)
        vc.onExit = onExit
        vc.onLogout = { [weak vc] in vc?.shutdown(); onLogout() }
        return vc
    }

    func updateUIViewController(_ vc: WorkspaceViewController, context: Context) {}

    static func dismantleUIViewController(_ vc: WorkspaceViewController, coordinator: ()) {
        vc.shutdown()
    }
}

// MARK: login

struct LoginView: View {
    @EnvironmentObject var model: AppModel
    @State private var server = AppConfig.serverURL.absoluteString
    @State private var password = ""
    @State private var totp = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Field?
    enum Field { case server, password, totp }

    var body: some View {
        VStack(spacing: 22) {
            Spacer()
            VStack(spacing: 6) {
                Image(systemName: "books.vertical").font(.system(size: 44)).foregroundStyle(.tint)
                Text("learnhub").font(.largeTitle.weight(.semibold))
                Text("Log in to your server").foregroundStyle(.secondary)
            }
            VStack(spacing: 12) {
                TextField("Server", text: $server)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($focus, equals: .server)
                    .accessibilityIdentifier("serverField")
                SecureField("Password", text: $password)
                    .textContentType(.password)
                    .focused($focus, equals: .password)
                    .submitLabel(.next)
                    .onSubmit { focus = .totp }
                    .accessibilityIdentifier("passwordField")
                TextField("Authenticator code (if set up)", text: $totp)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .focused($focus, equals: .totp)
                    .accessibilityIdentifier("totpField")
            }
            .textFieldStyle(.roundedBorder)
            .frame(maxWidth: 380)
            if let error {
                Text(error).foregroundStyle(.red).font(.callout).multilineTextAlignment(.center)
                    .frame(maxWidth: 380).accessibilityIdentifier("loginError")
            }
            Button {
                Task { await submit() }
            } label: {
                HStack {
                    if busy { ProgressView() }
                    Text("Log in").frame(minWidth: 120)
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(busy || password.isEmpty || server.isEmpty)
            .keyboardShortcut(.defaultAction)
            .accessibilityIdentifier("loginButton")
            Text("The app keeps a device token in the Keychain; you can revoke it on the server.")
                .font(.footnote).foregroundStyle(.secondary).frame(maxWidth: 380).multilineTextAlignment(.center)
            Spacer()
        }
        .padding()
        .onAppear { focus = .password }
    }

    private func submit() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.login(server: server, password: password, totp: totp)
        } catch let e as APIError {
            switch e.status {
            case 401: error = "Wrong password or code."
            case 429: error = "Too many attempts. Wait a few minutes and try again."
            default: error = e.localizedDescription
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: projects and sources

struct ProjectsView: View {
    @EnvironmentObject var model: AppModel
    @State private var projects: [Project] = []
    @State private var selected: Project?
    @State private var error: String?
    @State private var newTitle = ""
    @State private var showNew = false
    @State private var loaded = false

    var body: some View {
        NavigationSplitView {
            List(projects, selection: $selected) { p in
                Text(p.title).tag(p).accessibilityIdentifier("project-\(p.id)")
            }
            .navigationTitle("Projects")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Text(model.api.base.hostKey)
                        Button("Log out", role: .destructive) { model.logout() }
                    } label: { Image(systemName: "person.crop.circle") }
                    .accessibilityIdentifier("accountMenu")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showNew = true } label: { Image(systemName: "plus") }.accessibilityIdentifier("newProject")
                }
            }
            .overlay {
                if let error { Text(error).foregroundStyle(.red).padding() }
                else if loaded && projects.isEmpty { Text("No projects yet. Tap + to create one.").foregroundStyle(.secondary).padding() }
            }
            .refreshable { await load() }
        } detail: {
            if let p = selected {
                SourcesView(project: p).id(p.id)
            } else {
                Text("Choose a project").foregroundStyle(.secondary)
            }
        }
        .task { await load() }
        .alert("New project", isPresented: $showNew) {
            TextField("Title", text: $newTitle)
            Button("Create") { Task { await create() } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func load() async {
        do {
            projects = try await model.api.projects()
            error = nil
            if selected == nil {
                let last = UserDefaults.standard.string(forKey: "lastProject")
                selected = projects.first { $0.id == last } ?? (projects.count == 1 ? projects.first : nil)
            }
        } catch let e as APIError where e.isUnauthorized {
            model.logout(keepOutbox: true)
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }

    private func create() async {
        let t = newTitle.trimmingCharacters(in: .whitespaces)
        newTitle = ""
        guard !t.isEmpty else { return }
        do {
            let p = try await model.api.createProject(title: t)
            await load()
            selected = projects.first { $0.id == p.id } ?? p
        } catch { self.error = error.localizedDescription }
    }
}

struct SourcesView: View {
    @EnvironmentObject var model: AppModel
    let project: Project
    @State private var sources: [Source] = []
    @State private var error: String?
    @State private var importing = false
    @State private var uploading: String?
    @State private var loaded = false

    var body: some View {
        List {
            if let uploading {
                HStack { ProgressView(); Text("Uploading \(uploading)…") }
            }
            ForEach(sources) { s in
                Button { open(s) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "book.closed").foregroundStyle(.tint)
                        VStack(alignment: .leading) {
                            Text(s.displayTitle).foregroundStyle(.primary)
                            Text(statusText(s)).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if !s.isReady && s.status != "error" { ProgressView() }
                    }
                }
                .disabled(!s.isReady)
                .accessibilityIdentifier("source-\(s.id)")
            }
        }
        .overlay {
            if let error { Text(error).foregroundStyle(.red).padding() }
            else if loaded && sources.isEmpty && uploading == nil {
                ContentUnavailableView("No books yet", systemImage: "book", description: Text("Upload a PDF from Files."))
            }
        }
        .navigationTitle(project.title)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { importing = true } label: { Label("Upload PDF", systemImage: "square.and.arrow.up") }
                    .accessibilityIdentifier("uploadPDF")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { model.enter(project, source: nil, sources: sources) } label: { Label("Open workspace", systemImage: "rectangle.split.2x1") }
                    .accessibilityIdentifier("openWorkspace")
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first { Task { await upload(url) } }
        }
        .refreshable { await load() }
        .task {
            await load()
            // poll while something is being processed
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if sources.contains(where: { $0.status == "processing" }) { await load() }
            }
        }
    }

    private func statusText(_ s: Source) -> String {
        switch s.status {
        case "ready": return s.pages.map { "\($0) pages" } ?? "ready"
        case "error": return "Couldn't read: \(s.error ?? "error")"
        default: return "Processing…"
        }
    }

    private func open(_ s: Source) { model.enter(project, source: s.id, sources: sources) }

    private func load() async {
        do {
            sources = try await model.api.sources(project.id)
            error = nil
        } catch { self.error = error.localizedDescription }
        loaded = true
    }

    private func upload(_ url: URL) async {
        uploading = url.lastPathComponent
        defer { uploading = nil }
        do {
            _ = try await model.api.uploadSource(project.id, fileURL: url, title: url.deletingPathExtension().lastPathComponent)
            await load()
        } catch { self.error = "Upload failed: \(error.localizedDescription)" }
    }
}
