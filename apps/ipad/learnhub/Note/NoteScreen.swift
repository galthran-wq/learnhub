import SwiftUI

/// SwiftUI wrapper around `NoteInkViewController` (S8 note + ink spike).
struct NoteScreen: UIViewControllerRepresentable {
    let mode: NoteInkMode
    func makeUIViewController(context: Context) -> NoteInkViewController { NoteInkViewController(mode: mode) }
    func updateUIViewController(_ vc: NoteInkViewController, context: Context) {}
}
