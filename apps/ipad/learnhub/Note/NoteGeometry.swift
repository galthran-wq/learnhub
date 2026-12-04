import CoreGraphics
import Foundation

/// Note coordinates (decision 0017, contract §Notes "Note ink"). A note is laid out at a fixed column width;
/// 1 note pt = 1 CSS px, origin at the top-left of the note column. The web view scales the column to fit
/// (zoomScale = width / 720) and scrolls it; the ink layer uses the same mapping (spike S8):
///
///     content (scroll view coordinates, zoomed pt) = note pt * zoom
///     on screen (view pt)                          = note pt * zoom - contentOffset
///
/// A pure value type, so the mapping is unit-tested (learnhubTests/NoteGeometryTests).
struct NoteGeometry: Equatable {
    static let columnWidth: CGFloat = 720
    /// Blank room kept below the last text or ink, so there is always space to keep writing.
    static let writingRoom: CGFloat = 480
    /// Long notes render their PNG in bands of at most this many pt (8192 px texture limit at scale 3 = 2730 pt).
    static let renderBand: CGFloat = 2000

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

    /// The ink PNG covers [0, 0, columnWidth, h] of note space, where h covers every stroke (bottom + 2, rounded
    /// up to whole pt, at least 1). The text can grow or shrink independently of the ink (0017), so the PNG's
    /// height follows the ink, not the text; the sidecar stores w and h and the PC stretches the PNG to them.
    static func inkExtent(strokeBounds: CGRect) -> CGSize {
        guard !strokeBounds.isNull, !strokeBounds.isEmpty || strokeBounds.maxY > 0 else {
            return CGSize(width: columnWidth, height: 1)
        }
        return CGSize(width: columnWidth, height: max(1, ceil(strokeBounds.maxY + 2)))
    }

    /// The canvas's content size: the web view's, but never less than the column or the ink plus writing room.
    static func canvasContentSize(webContentSize: CGSize, zoom: CGFloat, inkBottom: CGFloat) -> CGSize {
        CGSize(width: max(webContentSize.width, columnWidth * zoom),
               height: max(webContentSize.height, (inkBottom + writingRoom) * zoom))
    }

    /// Max distance between two mappings of the same note points (text layer vs ink layer).
    static func drift(_ a: [CGPoint], _ b: [CGPoint]) -> CGFloat {
        zip(a, b).map { hypot($0.x - $1.x, $0.y - $1.y) }.max() ?? 0
    }

    /// Server paths of a note's ink files: notes/a/b.md -> notes/a/b.pkdrawing, .ink.png, .ink.json.
    static func inkPaths(note path: String) -> (drawing: String, png: String, json: String)? {
        guard path.hasPrefix("notes/"), path.hasSuffix(".md"), path.count > "notes/.md".count,
              !path.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
        else { return nil }
        let base = String(path.dropLast(3))
        return (base + ".pkdrawing", base + ".ink.png", base + ".ink.json")
    }
}
