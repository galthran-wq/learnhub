import PDFKit
import PencilKit
import UIKit

/// The view PDFKit puts over one page (via `PDFPageOverlayViewProvider`). It hosts a transparent
/// `PKCanvasView` whose *bounds* are always the page's display size in points, so the drawing's
/// coordinates are page display space no matter how PDFKit sizes the overlay. Any size mismatch is
/// absorbed by a scale transform (identity in practice; reported by the debug dump).
final class InkPageOverlay: UIView {
    let pageIndex: Int
    let pageSize: CGSize          // display space, pt
    let canvas = PKCanvasView()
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
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.isScrollEnabled = false          // fingers must reach PDFView's scroll view
        canvas.minimumZoomScale = 1
        canvas.maximumZoomScale = 1
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.bounds = CGRect(origin: .zero, size: pageSize)
        canvas.accessibilityIdentifier = "inkCanvas-\(pageIndex + 1)"
        addSubview(canvas)
    }

    required init?(coder: NSCoder) { fatalError() }

    var canvasScale: CGSize {
        CGSize(width: bounds.width / max(pageSize.width, 1), height: bounds.height / max(pageSize.height, 1))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let s = canvasScale
        canvas.transform = .identity
        canvas.bounds = CGRect(origin: .zero, size: pageSize)
        canvas.center = CGPoint(x: bounds.midX, y: bounds.midY)
        if abs(s.width - 1) > 0.0001 || abs(s.height - 1) > 0.0001 {
            canvas.transform = CGAffineTransform(scaleX: s.width, y: s.height)
        }
    }

    /// Optional sharpness fix for zoom: raise the backing scale of PencilKit's layers to
    /// screenScale × on-screen magnification so strokes are re-rasterised instead of upscaled.
    func setRenderScale(_ scale: CGFloat) {
        func apply(_ v: UIView) {
            v.contentScaleFactor = scale
            v.layer.contentsScale = scale
            for sub in v.subviews { apply(sub) }
        }
        apply(canvas)
        canvas.setNeedsDisplay()
        canvas.layer.sublayers?.forEach { $0.setNeedsDisplay() }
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
