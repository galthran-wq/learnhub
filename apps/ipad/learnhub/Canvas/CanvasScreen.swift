import SwiftUI

/// SwiftUI wrapper around `CanvasViewController` (S6 canvas page spike).
struct CanvasScreen: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> CanvasViewController { CanvasViewController() }
    func updateUIViewController(_ vc: CanvasViewController, context: Context) {}
}
