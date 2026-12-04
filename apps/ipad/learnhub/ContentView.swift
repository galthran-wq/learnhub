import SwiftUI

/// Spike app with three screens:
/// - shell (S4): native reader + WKWebView chat panel. Default.
/// - ink (S1): live PencilKit ink on the scrolling PDF. Chosen by `-doc NAME` (UI tests) or the switch button.
/// - canvas (S6): a canvas page with positioned elements and ink on top. Chosen by `-canvas` or the button.
/// - note (S8): a TipTap note in a web view with PencilKit ink on top. Chosen by `-note` or the button.
struct ContentView: View {
    enum Screen: String { case shell, ink, canvas, note }

    @AppStorage("screen") private var storedScreen = Screen.shell.rawValue
    @State private var screen: Screen = ContentView.initialScreen()
    @State private var doc = BundledDocs.initial
    @AppStorage("inkScaleFix") private var sharpZoomInk = false
    @State private var noteMode = NoteInkMode.launch

    var body: some View {
        Group {
            switch screen {
            case .shell:
                ShellView()
                    .ignoresSafeArea(.container, edges: .bottom)
                    .overlay(alignment: .bottomLeading) {
                        HStack {
                            Button("Ink spike →") { show(.ink) }
                                .buttonStyle(.borderedProminent)
                                .accessibilityIdentifier("switchToInk")
                            Button("Canvas spike →") { show(.canvas) }
                                .buttonStyle(.borderedProminent)
                                .accessibilityIdentifier("switchToCanvas")
                            Button("Note ink spike →") { show(.note) }
                                .buttonStyle(.borderedProminent)
                                .accessibilityIdentifier("switchToNote")
                        }
                        .padding(16)
                    }
            case .ink:
                inkScreen
            case .canvas:
                canvasScreen
            case .note:
                noteScreen
            }
        }
    }

    private static func initialScreen() -> Screen {
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-doc") { return .ink }
        if args.contains("-canvas") { return .canvas }
        if args.contains("-note") { return .note }
        if args.count > 1 { return .shell }   // other UI tests: always the shell
        return Screen(rawValue: UserDefaults.standard.string(forKey: "screen") ?? "") ?? .shell
    }

    private func show(_ s: Screen) {
        screen = s
        storedScreen = s.rawValue
    }

    private var canvasScreen: some View {
        NavigationStack {
            CanvasScreen()
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("learnhub · canvas page")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("← Reader + chat") { show(.shell) }
                    }
                }
        }
    }

    private var noteScreen: some View {
        NavigationStack {
            NoteScreen(mode: noteMode)
                .id(noteMode)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("learnhub · note + ink")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        // S8 device A/B: ink canvas over the web view vs inside its scroll content.
                        Picker("Ink layer", selection: $noteMode) {
                            Text("Overlay").tag(NoteInkMode.overlay)
                            Text("In content").tag(NoteInkMode.content)
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: noteMode) { _, m in UserDefaults.standard.set(m.rawValue, forKey: "noteMode") }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Insert text above") { NotificationCenter.default.post(name: .noteCommand, object: "insert") }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("← Reader + chat") { show(.shell) }
                    }
                }
        }
    }

    private var inkScreen: some View {
        NavigationStack {
            InkReaderView(docName: doc)
                .id(doc)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("learnhub · \(doc)")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        // S1 A/B for the device test: sharp ink at zoom (canvas zoomScale) vs plain canvas.
                        Toggle("Sharp zoom ink", isOn: $sharpZoomInk)
                            .toggleStyle(.button)
                            .onChange(of: sharpZoomInk) { _, _ in
                                NotificationCenter.default.post(name: .inkScaleFixChanged, object: nil)
                            }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu("Document") {
                            ForEach(BundledDocs.all, id: \.self) { name in
                                Button(name) { doc = name }
                            }
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Canvas") { show(.canvas) }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("← Reader + chat") { show(.shell) }
                    }
                }
        }
    }
}

#Preview {
    ContentView()
}
