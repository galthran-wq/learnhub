import SwiftUI

struct ContentView: View {
    var body: some View {
        NavigationStack {
            PDFKitView(url: Bundle.main.url(forResource: "sample", withExtension: "pdf"))
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("learnhub")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

#Preview {
    ContentView()
}
