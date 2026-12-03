import PDFKit
import SwiftUI

/// Thin SwiftUI wrapper around PDFKit's `PDFView`.
/// S1 will attach PencilKit canvases per page via `PDFPageOverlayViewProvider`.
struct PDFKitView: UIViewRepresentable {
    let url: URL?

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.accessibilityIdentifier = "pdfView"
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.autoScales = true
        view.usePageViewController(false)
        if let url, let document = PDFDocument(url: url) {
            view.document = document
            view.accessibilityValue = "pages:\(document.pageCount)"
        } else {
            view.accessibilityValue = "pages:0"
        }
        return view
    }

    func updateUIView(_ uiView: PDFView, context: Context) {}
}
