import PencilKit
import UIKit

/// Local ink files of one layer (decision 0006, spec 02 §Ink), laid out like the workspace:
///   <dir>/<layer>.pkdrawing   source of truth (layer space, pt)
///   <dir>/<layer>.ink.png     PKDrawing.image(from: [0,0,W,H], scale: 3), light appearance
///   <dir>/<layer>.ink.json    {"v":1,"w":W,"h":H,"scale":3,"page":N} for a book page (`pageNumber`),
///                             {"v":1,"w":720,"h":H,"scale":3,"layer":…,"space":…} for a note (0017)
/// A book page is `ink/<source>/<page:04>`, a note `notes/…/<slug>`. Without `layer` the file name is the 1-based
/// page number in 4 digits.
final class InkStore {
    let dir: URL
    let layer: String?
    let pngScale: CGFloat = 3
    /// Coordinate space written to the sidecar for layer stores.
    var layerSpace = "note column (top-left origin)"
    /// A book page: the sidecar says `page` (1-based) instead of `layer` and `space`.
    var pageNumber: Int?
    /// Long layers are rendered in bands of at most this many pt and stitched, so no single PencilKit render
    /// exceeds the GPU texture limit. nil = one render.
    var renderBand: CGFloat?
    private let io = DispatchQueue(label: "dev.learnhub.ink.io", qos: .utility)
    private let lock = NSLock()
    private var pngGeneration: [Int: Int] = [:]   // guarded by lock: newest requested render per page

    init(directory: URL, layer: String? = nil) {
        dir = directory
        self.layer = layer
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    func name(_ pageIndex: Int) -> String { layer ?? String(format: "%04d", pageIndex + 1) }
    func base(_ i: Int) -> URL { dir.appendingPathComponent(name(i)) }
    func drawingURL(_ i: Int) -> URL { URL(fileURLWithPath: base(i).path + ".pkdrawing") }
    func pngURL(_ i: Int) -> URL { URL(fileURLWithPath: base(i).path + ".ink.png") }
    func jsonURL(_ i: Int) -> URL { URL(fileURLWithPath: base(i).path + ".ink.json") }

    /// Page indexes (0-based) that have a local drawing.
    func pagesWithInk() -> [Int] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.compactMap { n -> Int? in
            guard n.hasSuffix(".pkdrawing"), let v = Int(n.dropLast(".pkdrawing".count)) else { return nil }
            return v - 1
        }.sorted()
    }

    func load(_ pageIndex: Int) -> PKDrawing? {
        guard let data = try? Data(contentsOf: drawingURL(pageIndex)) else { return nil }
        return try? PKDrawing(data: data)
    }

    /// True when the PNG is missing or older than the .pkdrawing (e.g. the app was killed before the render).
    func pngIsStale(_ pageIndex: Int) -> Bool {
        let fm = FileManager.default
        guard let d = (try? fm.attributesOfItem(atPath: drawingURL(pageIndex).path))?[.modificationDate] as? Date else { return false }
        guard let p = (try? fm.attributesOfItem(atPath: pngURL(pageIndex).path))?[.modificationDate] as? Date else { return true }
        return p < d
    }

    /// Writes the .pkdrawing synchronously (a few ms) and returns its bytes, or nil when the drawing is empty
    /// (then all three files are removed).
    @discardableResult
    func saveDrawing(_ drawing: PKDrawing, pageIndex: Int) -> Data? {
        if drawing.strokes.isEmpty {
            for u in [drawingURL(pageIndex), pngURL(pageIndex), jsonURL(pageIndex)] { try? FileManager.default.removeItem(at: u) }
            return nil
        }
        let data = drawing.dataRepresentation()
        try? data.write(to: drawingURL(pageIndex), options: .atomic)
        return data
    }

    /// Writes bytes downloaded from the server.
    func writeDownloaded(_ data: Data, pageIndex: Int) {
        try? data.write(to: drawingURL(pageIndex), options: .atomic)
    }

    func remove(_ pageIndex: Int) {
        for u in [drawingURL(pageIndex), pngURL(pageIndex), jsonURL(pageIndex)] { try? FileManager.default.removeItem(at: u) }
    }

    /// Renders and writes the PNG + JSON sidecar on a background queue. Only the newest request per page is
    /// rendered. `completion(png, json)` runs on the main thread (nil, nil when skipped).
    func savePNG(_ drawing: PKDrawing, pageIndex: Int, pageSize: CGSize, completion: ((Data?, Data?) -> Void)? = nil) {
        lock.lock()
        let gen = (pngGeneration[pageIndex] ?? 0) + 1
        pngGeneration[pageIndex] = gen
        lock.unlock()
        let scale = pngScale
        io.async { [weak self] in
            guard let self else { return }
            self.lock.lock()
            let latest = self.pngGeneration[pageIndex] == gen
            self.lock.unlock()
            guard latest, !drawing.strokes.isEmpty else {
                DispatchQueue.main.async { completion?(nil, nil) }
                return
            }
            let png = Self.renderPNG(drawing, pageSize: pageSize, scale: scale, band: self.renderBand)
            try? png?.write(to: self.pngURL(pageIndex), options: .atomic)
            var meta: [String: Any] = ["v": 1, "w": Double(pageSize.width), "h": Double(pageSize.height),
                                       "scale": Double(scale)]
            if let n = self.pageNumber {
                meta["page"] = n
            } else if let layer = self.layer {
                meta["layer"] = layer
                meta["space"] = self.layerSpace
            } else {
                meta["page"] = pageIndex + 1
            }
            let json = try? JSONSerialization.data(withJSONObject: meta, options: [.sortedKeys])
            try? json?.write(to: self.jsonURL(pageIndex), options: .atomic)
            DispatchQueue.main.async { completion?(png, json) }
        }
    }

    /// PencilKit renders the PNG itself (pixel-identical to the canvas), under a light trait collection so
    /// ink colours aren't adapted for dark mode.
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
}
