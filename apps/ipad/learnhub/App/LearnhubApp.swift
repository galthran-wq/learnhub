import SwiftUI

@main
struct LearnhubApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView().environmentObject(model)
        }
    }
}

/// Native login (0019: the device token lives in the Keychain), then the web app full screen (0023).
struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        switch model.phase {
        case .login:
            LoginView()
        case .shell:
            ShellView(api: model.api, outbox: model.outbox, transport: model.transport,
                      onAuthLost: { model.logout(keepOutbox: true, revoke: false) },
                      onFullscreen: { model.fullscreen = $0 })
                .ignoresSafeArea()
                .statusBarHidden(model.fullscreen)
                .id(model.api.base.absoluteString + (model.api.token ?? ""))
        }
    }
}

struct ShellView: UIViewControllerRepresentable {
    let api: API
    let outbox: Outbox
    let transport: APIOutboxTransport
    let onAuthLost: () -> Void
    let onFullscreen: (Bool) -> Void

    func makeUIViewController(context: Context) -> ShellViewController {
        let vc = ShellViewController(api: api, outbox: outbox, transport: transport)
        vc.onAuthLost = onAuthLost
        vc.onFullscreen = onFullscreen
        return vc
    }

    func updateUIViewController(_ vc: ShellViewController, context: Context) {}

    static func dismantleUIViewController(_ vc: ShellViewController, coordinator: ()) {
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
