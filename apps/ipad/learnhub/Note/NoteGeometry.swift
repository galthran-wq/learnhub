import CoreGraphics
import Foundation

/// S8: note coordinates (decision 0017). A note is laid out at a fixed column width; 1 note pt = 1 CSS px,
/// origin at the top-left of the note column. The web view scales the column to fit (zoomScale = width / 720)
/// and scrolls it; the ink layer uses the same mapping:
///
///     content (scroll view coordinates, zoomed pt) = note pt * zoom
///     on screen (view pt)                          = note pt * zoom - contentOffset
///
/// Pure value type so the mapping is unit-tested (learnhubTests/NoteGeometryTests).
struct NoteGeometry: Equatable {
    static let columnWidth: CGFloat = 720
    /// Blank room kept below the last text or ink, so there is always space to keep writing (note.css).
    static let writingRoom: CGFloat = 480

    var zoom: CGFloat
    var contentOffset: CGPoint

    static func fitZoom(viewWidth: CGFloat) -> CGFloat { viewWidth / columnWidth }

    func viewPoint(_ p: CGPoint) -> CGPoint {
        CGPoint(x: p.x * zoom - contentOffset.x, y: p.y * zoom - contentOffset.y)
    }

    func notePoint(_ v: CGPoint) -> CGPoint {
        CGPoint(x: (v.x + contentOffset.x) / zoom, y: (v.y + contentOffset.y) / zoom)
    }

    func viewRect(_ r: CGRect) -> CGRect {
        let o = viewPoint(r.origin)
        return CGRect(x: o.x, y: o.y, width: r.width * zoom, height: r.height * zoom)
    }

    /// Content offset that shows note point `p` at view point `v` (e.g. keep a point fixed while zooming).
    static func offset(showing p: CGPoint, at v: CGPoint, zoom: CGFloat) -> CGPoint {
        CGPoint(x: p.x * zoom - v.x, y: p.y * zoom - v.y)
    }

    /// The ink PNG covers [0, 0, columnWidth, h] of note space, where h covers every stroke (rounded up to
    /// whole pt, at least 1). The note text can grow or shrink independently of the ink (0017), so the PNG's
    /// height follows the ink, not the text; the sidecar stores w and h and the PC stretches the PNG to them.
    static func inkExtent(strokeBounds: CGRect) -> CGSize {
        guard !strokeBounds.isNull, !strokeBounds.isEmpty || strokeBounds.maxY > 0 else {
            return CGSize(width: columnWidth, height: 1)
        }
        return CGSize(width: columnWidth, height: max(1, ceil(strokeBounds.maxY + 2)))
    }

    /// Max distance between two mappings of the same note points (used for the per-frame drift numbers).
    static func drift(_ a: [CGPoint], _ b: [CGPoint]) -> CGFloat {
        zip(a, b).map { hypot($0.x - $1.x, $0.y - $1.y) }.max() ?? 0
    }
}
