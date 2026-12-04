import PencilKit
import UIKit

/// Per-page ink persistence (decision 0006, spec 02 §Layout):
///   Documents/ink/<doc>/<page:04>.pkdrawing   source of truth (page display space, pt)
///   Documents/ink/<doc>/<page:04>.ink.png     PKDrawing.image(from: [0,0,W,H], scale: 3), light appearance
///   Documents/ink/<doc>/<page:04>.ink.json    {"v":1,"page":N,"size":{"w":W,"h":H,"unit":"pt"},"scale":3,...}
/// Page numbers in file names are 1-based. Drawings are stored in the page's *display space*
/// (CropBox-relative, rotation applied, top-left origin, points; see spikes/s2-pdf-parity).
final class InkStore {
    let docID: String
    let dir: URL
    /// Canvas pages (S6): the layer's files are `<dir>/<layer>.pkdrawing|.ink.png|.ink.json`, e.g. `02.*`
    /// next to `02.canvas.json`, and the page index is ignored.
    let layer: String?
    let pngScale: CGFloat = 3
    /// Coordinate space written to the sidecar for layer stores (S6 canvas page, S8 note).
    var layerSpace = "canvas page (top-left origin)"
    /// S8 notes: long layers are rendered in bands of at most this many pt and stitched, so no single
    /// PencilKit render exceeds the GPU texture limit (8192 px at scale 3 is only 2730 pt). nil = one render.
    var renderBand: CGFloat?
    private let io = DispatchQueue(label: "dev.learnhub.ink.io", qos: .utility)
    private var pngGeneration: [Int: Int] = [:]   // guarded by statsLock: latest requested render per page

    // Timing stats (main thread writes; read by the debug dump).
    private(set) var pkSaves = 0
    private(set) var pkSaveMsMax = 0.0
    private(set) var pkSaveMsTotal = 0.0
    private let statsLock = NSLock()
    private var _pngSaves = 0
    private var _pngMsMax = 0.0
    private var _pngMsTotal = 0.0

    init(docID: String, reset: Bool = false) {
        self.docID = docID
        layer = nil
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        dir = docs.appendingPathComponent("ink", isDirectory: true).appendingPathComponent(docID, isDirectory: true)
        if reset { try? FileManager.default.removeItem(at: dir) }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    /// Canvas page ink layer (decision 0006 rules, canvas page coordinates).
    init(directory: URL, layer: String) {
        docID = layer
        dir = directory
        self.layer = layer
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    func base(_ pageIndex: Int) -> URL { dir.appendingPathComponent(layer ?? String(format: "%04d", pageIndex + 1)) }
    func drawingURL(_ i: Int) -> URL { base(i).appendingPathExtension("pkdrawing") }
    func pngURL(_ i: Int) -> URL { URL(fileURLWithPath: base(i).path + ".ink.png") }
    func jsonURL(_ i: Int) -> URL { URL(fileURLWithPath: base(i).path + ".ink.json") }

    func load(_ pageIndex: Int) -> PKDrawing? {
        guard let data = try? Data(contentsOf: drawingURL(pageIndex)) else { return nil }
        return try? PKDrawing(data: data)
    }

    /// True when the PNG is missing or older than the .pkdrawing (e.g. app killed before the PNG render finished).
    func pngIsStale(_ pageIndex: Int) -> Bool {
        let fm = FileManager.default
        guard let d = (try? fm.attributesOfItem(atPath: drawingURL(pageIndex).path))?[.modificationDate] as? Date else { return false }
        guard let p = (try? fm.attributesOfItem(atPath: pngURL(pageIndex).path))?[.modificationDate] as? Date else { return true }
        return p < d
    }

    /// Writes the .pkdrawing synchronously (cheap) on the calling (main) thread.
    func saveDrawing(_ drawing: PKDrawing, pageIndex: Int) {
        let t0 = CACurrentMediaTime()
        if drawing.strokes.isEmpty {
            for u in [drawingURL(pageIndex), pngURL(pageIndex), jsonURL(pageIndex)] { try? FileManager.default.removeItem(at: u) }
        } else {
            try? drawing.dataRepresentation().write(to: drawingURL(pageIndex), options: .atomic)
        }
        let ms = (CACurrentMediaTime() - t0) * 1000
        pkSaves += 1; pkSaveMsTotal += ms; pkSaveMsMax = max(pkSaveMsMax, ms)
    }

    /// Renders and writes the PNG + JSON sidecar on a background queue. Only the newest request per page is rendered.
    func savePNG(_ drawing: PKDrawing, pageIndex: Int, pageSize: CGSize, completion: (() -> Void)? = nil) {
        statsLock.lock()
        let gen = (pngGeneration[pageIndex] ?? 0) + 1
        pngGeneration[pageIndex] = gen
        statsLock.unlock()
        let scale = pngScale
        io.async { [weak self] in
            guard let self else { return }
            self.statsLock.lock()
            let latest = self.pngGeneration[pageIndex] == gen
            self.statsLock.unlock()
            guard latest else { completion.map { DispatchQueue.main.async(execute: $0) }; return }
            if drawing.strokes.isEmpty { completion.map { DispatchQueue.main.async(execute: $0) }; return }
            let t0 = CACurrentMediaTime()
            let png = Self.renderPNG(drawing, pageSize: pageSize, scale: scale, band: self.renderBand)
            try? png?.write(to: self.pngURL(pageIndex), options: .atomic)
            var meta: [String: Any] = [
                "v": 1, "page": pageIndex + 1,
                "size": ["w": Double(pageSize.width), "h": Double(pageSize.height), "unit": "pt"],
                "scale": Double(scale), "strokes": drawing.strokes.count,
                "space": "display (CropBox-relative, rotation applied, top-left origin)",
                "saved": ISO8601DateFormatter().string(from: Date()),
            ]
            if let layer = self.layer {
                meta.removeValue(forKey: "page")
                meta["layer"] = layer
                meta["space"] = self.layerSpace
            }
            if let j = try? JSONSerialization.data(withJSONObject: meta, options: [.sortedKeys]) {
                try? j.write(to: self.jsonURL(pageIndex), options: .atomic)
            }
            let ms = (CACurrentMediaTime() - t0) * 1000
            self.statsLock.lock(); self._pngSaves += 1; self._pngMsTotal += ms; self._pngMsMax = max(self._pngMsMax, ms); self.statsLock.unlock()
            completion.map { DispatchQueue.main.async(execute: $0) }
        }
    }

    /// PencilKit renders the PNG itself (pixel-identical to the canvas). Forced light appearance so
    /// PencilKit doesn't adapt ink colours for dark mode.
    static func renderPNG(_ drawing: PKDrawing, pageSize: CGSize, scale: CGFloat, band: CGFloat? = nil) -> Data? {
        if let band, pageSize.height > band {
            return renderBanded(drawing, pageSize: pageSize, scale: scale, band: band)
        }
        var image: UIImage?
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            image = drawing.image(from: CGRect(origin: .zero, size: pageSize), scale: scale)
        }
        return image?.pngData()
    }

    /// Renders [0, 0, W, H] as horizontal bands and draws them into one bitmap of W*scale x H*scale px.
    static func renderBanded(_ drawing: PKDrawing, pageSize: CGSize, scale: CGFloat, band: CGFloat) -> Data? {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = scale
        fmt.opaque = false
        fmt.preferredRange = .standard
        let img = UIGraphicsImageRenderer(size: pageSize, format: fmt).image { _ in
            var y: CGFloat = 0
            while y < pageSize.height {
                let h = min(band, pageSize.height - y)
                let r = CGRect(x: 0, y: y, width: pageSize.width, height: h)
                var part: UIImage?
                UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
                    part = drawing.image(from: r, scale: scale)
                }
                part?.draw(in: r)
                y += h
            }
        }
        return img.pngData()
    }

    /// Blocks until queued PNG writes are done.
    func flush() { io.sync {} }

    func stats() -> [String: Any] {
        statsLock.lock(); defer { statsLock.unlock() }
        return [
            "pkdrawingSaves": pkSaves, "pkdrawingSaveMsMax": pkSaveMsMax,
            "pkdrawingSaveMsAvg": pkSaves > 0 ? pkSaveMsTotal / Double(pkSaves) : 0,
            "pngSaves": _pngSaves, "pngMsMax": _pngMsMax,
            "pngMsAvg": _pngSaves > 0 ? _pngMsTotal / Double(_pngSaves) : 0,
        ]
    }
}
