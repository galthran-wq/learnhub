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

    /// Connected regions of pixels matching `pred` inside `region` (window pt), sampled every `step` px (4-neighbour),
    /// with at least `minSamples` samples: bounding box and centroid in window pt.
    func components(_ region: CGRect, step: Int = 2, minSamples: Int = 6, _ pred: (Int, Int, Int) -> Bool) -> [Blob] {
        let s = scale
        let x0 = max(0, Int(region.minX * s)), x1 = min(w, Int(region.maxX * s))
        let y0 = max(0, Int(region.minY * s)), y1 = min(h, Int(region.maxY * s))
        guard x0 < x1, y0 < y1 else { return [] }
        let gw = (x1 - x0 + step - 1) / step, gh = (y1 - y0 + step - 1) / step
        var mask = [Bool](repeating: false, count: gw * gh)
        for gy in 0..<gh {
            for gx in 0..<gw {
                let i = ((y0 + gy * step) * w + (x0 + gx * step)) * 4
                mask[gy * gw + gx] = pred(Int(data[i]), Int(data[i + 1]), Int(data[i + 2]))
            }
        }
        var seen = [Bool](repeating: false, count: gw * gh)
        var out: [Blob] = []
        var stack: [Int] = []
        for start in 0..<(gw * gh) where mask[start] && !seen[start] {
            seen[start] = true
            stack.append(start)
            var n = 0, mnx = Int.max, mny = Int.max, mxx = -1, mxy = -1
            var sx = 0.0, sy = 0.0
            while let k = stack.popLast() {
                let gx = k % gw, gy = k / gw
                n += 1; sx += Double(gx); sy += Double(gy)
                mnx = min(mnx, gx); mxx = max(mxx, gx); mny = min(mny, gy); mxy = max(mxy, gy)
                for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let nx = gx + dx, ny = gy + dy
                    guard nx >= 0, ny >= 0, nx < gw, ny < gh else { continue }
                    let j = ny * gw + nx
                    if mask[j] && !seen[j] { seen[j] = true; stack.append(j) }
                }
            }
            guard n >= minSamples else { continue }
            let st = CGFloat(step)
            out.append(Blob(bbox: CGRect(x: (CGFloat(x0) + CGFloat(mnx) * st) / s, y: (CGFloat(y0) + CGFloat(mny) * st) / s,
                                         width: CGFloat(mxx - mnx + 1) * st / s, height: CGFloat(mxy - mny + 1) * st / s),
                            centroid: CGPoint(x: (CGFloat(x0) + CGFloat(sx / Double(n)) * st + 0.5) / s, y: (CGFloat(y0) + CGFloat(sy / Double(n)) * st + 0.5) / s), n: n))
        }
        return out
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
