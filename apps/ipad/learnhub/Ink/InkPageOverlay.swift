import PDFKit
import PencilKit
import UIKit

/// The view PDFKit puts over one page (via `PDFPageOverlayViewProvider`). It hosts a transparent
/// `PKCanvasView` whose *content* coordinates are always the page's display space in points, so the
/// drawing is stored in page display space no matter how PDFKit sizes or zooms the overlay.
///
/// Sharpness: PDFView zooms by scaling its document view, so a plain canvas is rasterised at
/// 1 pt = screenScale px and then upscaled (blurry at 2-4x). Instead the canvas is laid out at k times the
/// page size inside a `scaler` view transformed by 1/k, and uses its own `zoomScale = k`, where k is the
/// on-screen magnification. PencilKit then renders strokes natively at the final resolution.
final class InkPageOverlay: UIView {
    private(set) var pageIndex: Int
    private(set) var pageSize: CGSize          // display space, pt
    let canvas = PKCanvasView()
    private let scaler = UIView()
    private(set) var renderMag: CGFloat = 1
    var dirty = false
    var isLoading = false

    init(pageIndex: Int, pageSize: CGSize) {
        self.pageIndex = pageIndex
        self.pageSize = pageSize
        super.init(frame: CGRect(origin: .zero, size: pageSize))
        backgroundColor = .clear
        isOpaque = false
        // The page is always white paper: never let PencilKit invert ink colours for dark mode.
        overrideUserInterfaceStyle = .light
        scaler.backgroundColor = .clear
        scaler.isOpaque = false
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.isScrollEnabled = false          // fingers must reach PDFView's scroll view
        canvas.minimumZoomScale = 1
        canvas.maximumZoomScale = 1
        canvas.bouncesZoom = false
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.accessibilityIdentifier = "inkCanvas-\(pageIndex + 1)"
        addSubview(scaler)
        scaler.addSubview(canvas)
        layoutCanvas()
    }

    required init?(coder: NSCoder) { fatalError() }

    var canvasScale: CGSize {
        CGSize(width: bounds.width / max(pageSize.width, 1), height: bounds.height / max(pageSize.height, 1))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutCanvas()
    }

    private func layoutCanvas() {
        let k = renderMag
        let s = canvasScale
        let big = CGRect(x: 0, y: 0, width: pageSize.width * k, height: pageSize.height * k)
        scaler.transform = .identity
        scaler.bounds = big
        scaler.center = CGPoint(x: bounds.midX, y: bounds.midY)
        scaler.transform = CGAffineTransform(scaleX: s.width / k, y: s.height / k)
        // Only touch the canvas when something changed: re-setting zoom/offset mid-stroke must not happen.
        if canvas.frame != big { canvas.frame = big }
        if abs(canvas.zoomScale - k) > 0.0001 {
            canvas.minimumZoomScale = min(k, canvas.zoomScale)
            canvas.maximumZoomScale = max(k, canvas.zoomScale)
            canvas.zoomScale = k
            canvas.minimumZoomScale = k
            canvas.maximumZoomScale = k
        }
        if canvas.contentSize != big.size { canvas.contentSize = big.size }
        if canvas.contentOffset != .zero { canvas.contentOffset = .zero }
    }

    /// Re-targets a pooled overlay to another page (cheaper than a new PKCanvasView while scrolling).
    func reuse(pageIndex: Int, pageSize: CGSize) {
        self.pageIndex = pageIndex
        self.pageSize = pageSize
        dirty = false
        isLoading = true
        canvas.drawing = PKDrawing()
        canvas.undoManager?.removeAllActions()
        isLoading = false
        canvas.accessibilityIdentifier = "inkCanvas-\(pageIndex + 1)"
        transform = .identity
        frame = CGRect(origin: .zero, size: pageSize)
        layoutCanvas()
    }

    /// k = on-screen points per page point (1 disables the sharpness fix).
    func setRenderMagnification(_ k: CGFloat) {
        // PencilKit's live-stroke layer spans the whole canvas: above the 8192 px Metal texture limit it gets
        // clamped, and the in-progress stroke is drawn scaled/displaced (S1: 1.29x at 4x zoom, = 10546/8192 px).
        // Cap the canvas at ~8000 px on its long side; beyond that, ink is mildly upscaled instead.
        let screen = window?.screen.scale ?? traitCollection.displayScale
        let maxK = 8000 / (max(screen, 1) * max(pageSize.width, pageSize.height, 1))
        let k = min(max(k, 1), max(1, maxK))
        guard abs(k - renderMag) > 0.01 else { return }
        renderMag = k
        layoutCanvas()
    }

    /// S1 finding: with zoomScale != 1, a stroke committed while zoomed is stored but not drawn until the
    /// canvas re-renders. Two ways to force that; `mode` is chosen by InkReaderViewController.refreshMode.
    func refreshRender(mode: String) {
        guard renderMag > 1.01 else { return }
        switch mode {
        case "drawing":
            isLoading = true
            let d = canvas.drawing
            canvas.drawing = PKDrawing()
            canvas.drawing = d
            isLoading = false
        case "zoom":
            let k = renderMag
            renderMag = 1
            layoutCanvas()
            renderMag = k
            layoutCanvas()
        default:
            break
        }
    }
}

/// Display size of a page in points: effective CropBox, rotation applied (spikes/s2-pdf-parity).
func displaySize(of page: PDFPage) -> CGSize {
    let crop = page.bounds(for: .cropBox)
    return page.rotation % 180 == 0 ? crop.size : CGSize(width: crop.height, height: crop.width)
}

/// Display space (top-left origin) -> PDF page space, for PDFView APIs.
func pdfPoint(fromDisplay p: CGPoint, on page: PDFPage) -> CGPoint {
    let crop = page.bounds(for: .cropBox)
    let h = page.rotation % 180 == 0 ? crop.height : crop.width
    let t = page.transform(for: .cropBox).inverted()
    return CGPoint(x: p.x, y: h - p.y).applying(t)
}
