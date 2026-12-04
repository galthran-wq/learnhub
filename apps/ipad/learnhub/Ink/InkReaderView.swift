import SwiftUI

/// SwiftUI wrapper around `InkReaderViewController`.
struct InkReaderView: UIViewControllerRepresentable {
    let docName: String

    func makeUIViewController(context: Context) -> InkReaderViewController {
        InkReaderViewController(documentURL: Bundle.main.url(forResource: docName, withExtension: "pdf"), docID: docName)
    }

    func updateUIViewController(_ vc: InkReaderViewController, context: Context) {}
}

/// Bundled PDFs: longbook (generated, 320 pp), thinkpython2 (downloaded in CI, if present), sample (6 pp).
/// `-doc NAME` picks the initial one.
enum BundledDocs {
    static let all: [String] = ["longbook", "thinkpython2", "sample"].filter { Bundle.main.url(forResource: $0, withExtension: "pdf") != nil }
    static var initial: String {
        if let d = UserDefaults.standard.string(forKey: "doc"), all.contains(d) { return d }
        return all.first ?? "sample"
    }
}
