import PDFKit
import UIKit

/// Transient tutor annotations (client tool `annotate`, 11-mvp-contracts): arrows, braces, underlines and
/// margin notes attached to quotes. Drawn by a full-page PDFAnnotation in page space (y up), so they scale and
/// scroll with the page. Geometry comes from the quote's line rects (PDFKit text on the page).
final class AIMarkAnnotation: PDFAnnotation {
    enum Shape {
        case underline(lines: [CGRect])
        case brace(lines: [CGRect], label: String?)
        case arrow(from: [CGRect], to: [CGRect], label: String?)
        /// One end of an arrow that crosses pages: points at `lines` from the right margin.
        case arrowEnd(lines: [CGRect], label: String?)
        case marginNote(lines: [CGRect], text: String)
    }

    static let ink = UIColor(red: 0.486, green: 0.361, blue: 0.902, alpha: 1)   // #7c5ce6, the tutor's colour
    let shapes: [Shape]
    let pageBox: CGRect
    /// Right edge of the page's text column (page space); arrows and notes go in the margin beyond it.
    let columnRight: CGFloat

    init(page: PDFPage, shapes: [Shape]) {
        self.shapes = shapes
        pageBox = page.bounds(for: .cropBox)
        var col: CGFloat = 0
        if let n = page.string?.utf16.count, n > 0, let all = page.selection(for: NSRange(location: 0, length: n)) {
            col = QuoteResolver.lineRects(all, page: page).map(\.maxX).max() ?? 0
        }
        columnRight = min(col, pageBox.maxX - 20)
        super.init(bounds: pageBox, forType: .ink, withProperties: nil)
        userName = "lh-ai-mark"
        shouldDisplay = true
        shouldPrint = false
    }

    required init?(coder: NSCoder) { fatalError() }

    override func draw(with box: PDFDisplayBox, in context: CGContext) {
        UIGraphicsPushContext(context)
        defer { UIGraphicsPopContext() }
        context.saveGState()
        context.setStrokeColor(Self.ink.cgColor)
        context.setFillColor(Self.ink.cgColor)
        context.setLineWidth(1.6)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        for s in shapes { draw(s, context) }
        context.restoreGState()
    }

    private func union(_ r: [CGRect]) -> CGRect { r.dropFirst().reduce(r.first ?? .zero) { $0.union($1) } }

    private func draw(_ s: Shape, _ c: CGContext) {
        switch s {
        case .underline(let lines):
            for r in lines {
                let y = r.minY - 1.2
                c.move(to: CGPoint(x: r.minX, y: y))
                c.addQuadCurve(to: CGPoint(x: r.maxX, y: y - 0.4), control: CGPoint(x: r.midX, y: y - 2.2))
                c.strokePath()
            }
        case .brace(let lines, let label):
            let b = union(lines).insetBy(dx: 0, dy: -1.5)
            let x = b.minX - 7, t = b.maxY, bot = b.minY, m = b.midY, k = min(6, (t - bot) / 4)
            c.move(to: CGPoint(x: x + 5, y: t))
            c.addQuadCurve(to: CGPoint(x: x, y: t - k), control: CGPoint(x: x, y: t))
            c.addLine(to: CGPoint(x: x, y: m + k))
            c.addQuadCurve(to: CGPoint(x: x - 5, y: m), control: CGPoint(x: x, y: m))
            c.addQuadCurve(to: CGPoint(x: x, y: m - k), control: CGPoint(x: x, y: m))
            c.addLine(to: CGPoint(x: x, y: bot + k))
            c.addQuadCurve(to: CGPoint(x: x + 5, y: bot), control: CGPoint(x: x, y: bot))
            c.strokePath()
            if let label, !label.isEmpty {
                let avail = x - 8 - pageBox.minX - 4
                if avail >= 40 {
                    text(label, in: CGRect(x: pageBox.minX + 4, y: m - 30, width: avail, height: 60), align: .right, c, vCenter: m)
                } else {
                    text(label, in: CGRect(x: b.minX, y: t + 2, width: max(80, b.width), height: 24), align: .left, c, vCenter: nil)
                }
            }
        case .arrow(let from, let to, let label):
            let a = union(from), b = union(to)
            let sx = a.maxX + 2, sy = a.midY, ex = b.maxX + 3, ey = b.midY
            let x0 = max(a.maxX, b.maxX, columnRight) + 6
            let k = min(56, 14 + abs(ey - sy) * 0.08) / 0.75
            c.move(to: CGPoint(x: sx, y: sy))
            c.addLine(to: CGPoint(x: x0, y: sy))
            c.addCurve(to: CGPoint(x: x0, y: ey), control1: CGPoint(x: x0 + k, y: sy), control2: CGPoint(x: x0 + k, y: ey))
            c.addLine(to: CGPoint(x: ex, y: ey))
            c.strokePath()
            arrowHead(at: CGPoint(x: ex, y: ey), pointingLeft: true, c)
            if let label, !label.isEmpty {
                let ax = x0 + 0.75 * k + 4
                text(label, in: CGRect(x: ax, y: (sy + ey) / 2 - 30, width: max(40, pageBox.maxX - ax - 4), height: 60),
                     align: .left, c, vCenter: (sy + ey) / 2)
            }
        case .arrowEnd(let lines, let label):
            let b = union(lines)
            let ex = b.maxX + 3, ey = b.midY
            let sx = min(pageBox.maxX - 6, max(b.maxX, columnRight) + 30)
            c.move(to: CGPoint(x: sx, y: ey + 14))
            c.addQuadCurve(to: CGPoint(x: ex, y: ey), control: CGPoint(x: sx, y: ey))
            c.strokePath()
            arrowHead(at: CGPoint(x: ex, y: ey), pointingLeft: true, c)
            if let label, !label.isEmpty {
                text(label, in: CGRect(x: max(b.maxX + 6, sx - 60), y: ey + 16, width: max(60, pageBox.maxX - sx + 56), height: 24),
                     align: .left, c, vCenter: nil)
            }
        case .marginNote(let lines, let note):
            let b = union(lines)
            let right = pageBox.maxX - 6
            var x = max(b.maxX, columnRight) + 10
            var w = right - x
            if w < 70 { w = min(150, pageBox.width * 0.3); x = right - w }
            let font = UIFont.systemFont(ofSize: 8.5)
            let para = NSMutableParagraphStyle()
            para.lineBreakMode = .byWordWrapping
            let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor(white: 0.15, alpha: 1), .paragraphStyle: para]
            let size = (note as NSString).boundingRect(with: CGSize(width: w - 8, height: 400), options: [.usesLineFragmentOrigin],
                                                       attributes: attrs, context: nil).size
            let h = ceil(size.height) + 8
            let top = b.maxY + 2
            let box = CGRect(x: x, y: top - h, width: w, height: h)
            // connector from the passage to the note
            c.setLineWidth(0.8)
            c.move(to: CGPoint(x: b.maxX + 2, y: b.midY))
            c.addLine(to: CGPoint(x: box.minX, y: min(box.maxY - 6, max(box.minY + 6, b.midY))))
            c.strokePath()
            c.saveGState()
            c.setFillColor(UIColor(red: 0.95, green: 0.93, blue: 1, alpha: 0.95).cgColor)
            c.addPath(UIBezierPath(roundedRect: box, cornerRadius: 3).cgPath)
            c.drawPath(using: .fillStroke)
            c.restoreGState()
            flipped(c, box: box.insetBy(dx: 4, dy: 4)) { r in
                (note as NSString).draw(with: r, options: [.usesLineFragmentOrigin], attributes: attrs, context: nil)
            }
        }
    }

    private func arrowHead(at p: CGPoint, pointingLeft: Bool, _ c: CGContext) {
        let d: CGFloat = pointingLeft ? 1 : -1
        c.move(to: CGPoint(x: p.x + 5 * d, y: p.y + 3.5))
        c.addLine(to: p)
        c.addLine(to: CGPoint(x: p.x + 5 * d, y: p.y - 3.5))
        c.strokePath()
    }

    /// Draws text in a y-down rect placed at `box` (page space, y up).
    private func flipped(_ c: CGContext, box: CGRect, _ body: (CGRect) -> Void) {
        c.saveGState()
        c.translateBy(x: box.minX, y: box.maxY)
        c.scaleBy(x: 1, y: -1)
        body(CGRect(origin: .zero, size: box.size))
        c.restoreGState()
    }

    private func text(_ s: String, in r: CGRect, align: NSTextAlignment, _ c: CGContext, vCenter: CGFloat?) {
        let para = NSMutableParagraphStyle()
        para.alignment = align
        para.lineBreakMode = .byWordWrapping
        let attrs: [NSAttributedString.Key: Any] = [.font: UIFont.italicSystemFont(ofSize: 9), .foregroundColor: Self.ink, .paragraphStyle: para]
        let size = (s as NSString).boundingRect(with: CGSize(width: r.width, height: r.height), options: [.usesLineFragmentOrigin],
                                                attributes: attrs, context: nil).size
        let h = min(r.height, ceil(size.height))
        let y = vCenter.map { $0 - h / 2 } ?? r.minY
        flipped(c, box: CGRect(x: r.minX, y: y, width: r.width, height: h)) { rr in
            (s as NSString).draw(with: rr, options: [.usesLineFragmentOrigin], attributes: attrs, context: nil)
        }
    }
}
