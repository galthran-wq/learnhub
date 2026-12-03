import SwiftUI

struct ContentView: View {
    @State private var doc = BundledDocs.initial

    var body: some View {
        NavigationStack {
            InkReaderView(docName: doc)
                .id(doc)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("learnhub · \(doc)")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if BundledDocs.all.count > 1 {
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
