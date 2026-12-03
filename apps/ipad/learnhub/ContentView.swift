import SwiftUI

struct ContentView: View {
    var body: some View {
        // S4: native reader + WKWebView side panel (see Shell/). PDFKitView is kept for S1.
        ShellView()
            .ignoresSafeArea(.container, edges: .bottom)
    }
}

#Preview {
    ContentView()
}
