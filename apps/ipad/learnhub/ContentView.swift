import SwiftUI

struct ContentView: View {
    @State private var doc = BundledDocs.initial
    @AppStorage("inkScaleFix") private var sharpZoomInk = false

    var body: some View {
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
                }
        }
    }
}

#Preview {
    ContentView()
}
