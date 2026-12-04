import PencilKit
import UIKit

/// The app's one PencilKit tool palette. Book pages and notes share it, so the tool picked on a book is the tool
/// on a note too, and "Pencil draws / selects" (⌘⇧D) shows or hides it for both.
@MainActor
enum InkToolPalette {
    static let picker: PKToolPicker = {
        let p = PKToolPicker()
        p.selectedTool = PKInkingTool(.pen, color: .black, width: 2)
        return p
    }()
}

/// An invisible view that can become first responder, so the tool picker can be shown with nothing else focused.
final class ToolPickerAnchor: UIView {
    override var canBecomeFirstResponder: Bool { true }
}
