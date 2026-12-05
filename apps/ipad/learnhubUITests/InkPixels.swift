import UIKit
import XCTest

/// RGBA8 pixels of a screenshot, with a point → pixel scale.
struct Pixels {
    let w: Int, h: Int
    let data: [UInt8]
    let scale: CGFloat

    init?(_ shot: XCUIScreenshot) {
        guard let cg = shot.image.cgImage else { return nil }
        self.init(cgImage: cg, scale: CGFloat(cg.width) / shot.image.size.width)
    }

    init?(cgImage cg: CGImage, scale: CGFloat) {
        w = cg.width; h = cg.height
        var buf = [UInt8](repeating: 0, count: w * h * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { p in
            guard let ctx = CGContext(data: p.baseAddress, width: cg.width, height: cg.height, bitsPerComponent: 8,
                                      bytesPerRow: cg.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            return true
        }
        guard ok else { return nil }
        data = buf
        self.scale = scale
    }

    func rgb(_ x: Int, _ y: Int) -> (Int, Int, Int) {
        let i = (y * w + x) * 4
        return (Int(data[i]), Int(data[i + 1]), Int(data[i + 2]))
    }

    static func teal(_ r: Int, _ g: Int, _ b: Int) -> Bool { r < 70 && g > 115 && g < 185 && b > 115 && b < 185 && abs(g - b) < 30 }
    static func magenta(_ r: Int, _ g: Int, _ b: Int) -> Bool { r > 170 && g < 120 && b > 170 }

    struct Blob { var bbox: CGRect; var centroid: CGPoint; var n: Int }

    /// Pixels matching `pred` inside `region` (window pt): bounding box and centroid in window pt.
    func blob(_ region: CGRect, _ pred: (Int, Int, Int) -> Bool) -> Blob? {
        let s = scale
        let x0 = max(0, Int((region.minX * s).rounded(.down))), x1 = min(w, Int((region.maxX * s).rounded(.up)))
        let y0 = max(0, Int((region.minY * s).rounded(.down))), y1 = min(h, Int((region.maxY * s).rounded(.up)))
        guard x0 < x1, y0 < y1 else { return nil }
        var mnx = Int.max, mny = Int.max, mxx = -1, mxy = -1, n = 0
        var sx = 0.0, sy = 0.0
        for y in y0..<y1 {
            for x in x0..<x1 {
                let i = (y * w + x) * 4
                if pred(Int(data[i]), Int(data[i + 1]), Int(data[i + 2])) {
                    n += 1; sx += Double(x) + 0.5; sy += Double(y) + 0.5
                    mnx = min(mnx, x); mxx = max(mxx, x); mny = min(mny, y); mxy = max(mxy, y)
                }
            }
        }
        guard n > 0 else { return nil }
        return Blob(bbox: CGRect(x: CGFloat(mnx) / s, y: CGFloat(mny) / s, width: CGFloat(mxx - mnx + 1) / s, height: CGFloat(mxy - mny + 1) / s),
                    centroid: CGPoint(x: sx / Double(n) / s, y: sy / Double(n) / s), n: n)
    }

    /// Edge sharpness of a horizontal stroke: along the column at window x, from `y0` to `y1` (pt), the number of
    /// pixels on the top edge whose "magenta-ness" (255 − green) is between 10 % and 90 % of the peak.
    func edgeRamp(x: CGFloat, y0: CGFloat, y1: CGFloat) -> (ramp: Int, peak: Int)? {
        let px = Int(x * scale)
        let a = max(0, Int(y0 * scale)), b = min(h - 1, Int(y1 * scale))
        guard px >= 0, px < w, a < b else { return nil }
        let v = (a...b).map { 255 - rgb(px, $0).1 }
        guard let peak = v.max(), peak > 60, let top = v.firstIndex(where: { $0 >= peak * 9 / 10 }) else { return nil }
        var start = top
        while start > 0 && v[start - 1] > peak / 10 { start -= 1 }
        return (top - start, peak)
    }
}
