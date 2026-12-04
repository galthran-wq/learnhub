import PDFKit
import UIKit
import WebKit

/// Serves the canvas web layer and panel from one origin, so the renderer (in the app bundle) can load
/// assets from the artifact folder (in Documents):
///   lh://app/<path>                                  bundled `canvasweb/` (renderer, KaTeX, panel)
///   lh://artifact/<path>                             the artifact folder (assets/…)
///   lh://snippet/<source>/<page>?rect=x1,y1,x2,y2&scale=3   PNG of that region of a bundled PDF page
/// The snippet URL is the iPad twin of a PC server endpoint: same anchor in, same pixels out.
final class CanvasSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "lh"
    let appDir: URL
    let artifactDir: URL
    private var docs: [String: PDFDocument] = [:]
    private(set) var snippetRenders: [[String: Any]] = []

    init(artifactDir: URL) {
        appDir = Bundle.main.url(forResource: "canvasweb", withExtension: nil) ?? Bundle.main.bundleURL
        self.artifactDir = artifactDir
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return fail(task, 400) }
        switch url.host {
        case "app": serveFile(task, url, under: appDir)
        case "artifact": serveFile(task, url, under: artifactDir)
        case "snippet": serveSnippet(task, url)
        default: fail(task, 404)
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private func serveFile(_ task: WKURLSchemeTask, _ url: URL, under base: URL) {
        let file = base.appendingPathComponent(url.path).standardizedFileURL
        guard file.path.hasPrefix(base.standardizedFileURL.path), let data = try? Data(contentsOf: file) else { return fail(task, 404) }
        respond(task, url, data, Self.mime(file.pathExtension))
    }

    private func serveSnippet(_ task: WKURLSchemeTask, _ url: URL) {
        let parts = url.pathComponents.filter { $0 != "/" }
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let r = (q.first { $0.name == "rect" }?.value ?? "").split(separator: ",").compactMap { Double($0) }
        let scale = CGFloat(Double(q.first { $0.name == "scale" }?.value ?? "") ?? 3)
        guard parts.count == 2, let pageNo = Int(parts[1]), r.count == 4,
              let doc = pdf(parts[0]), let page = doc.page(at: pageNo - 1) else { return fail(task, 404) }
        let rect = CGRect(x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1])
        let t0 = CACurrentMediaTime()
        guard let png = Self.renderSnippet(page: page, rect: rect, scale: scale) else { return fail(task, 500) }
        snippetRenders.append(["source": parts[0], "page": pageNo, "ms": (CACurrentMediaTime() - t0) * 1000, "bytes": png.count] as [String: Any])
        respond(task, url, png, "image/png")
    }

    private func pdf(_ source: String) -> PDFDocument? {
        if let d = docs[source] { return d }
        guard let u = Bundle.main.url(forResource: source, withExtension: "pdf"), let d = PDFDocument(url: u) else { return nil }
        docs[source] = d
        return d
    }

    /// Renders `rect` (page display space: CropBox-relative, rotation applied, top-left origin, pt).
    /// `PDFPage.draw(with: .cropBox, to:)` draws display space into a bottom-left-origin context (S2), so
    /// flip once for UIKit's top-left context and shift by the region origin.
    static func renderSnippet(page: PDFPage, rect: CGRect, scale: CGFloat) -> Data? {
        let disp = displaySize(of: page)
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = scale
        fmt.opaque = true
        let img = UIGraphicsImageRenderer(size: rect.size, format: fmt).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: rect.size))
            let cg = ctx.cgContext
            cg.translateBy(x: -rect.minX, y: -rect.minY)
            cg.translateBy(x: 0, y: disp.height)
            cg.scaleBy(x: 1, y: -1)
            page.draw(with: .cropBox, to: cg)
        }
        return img.pngData()
    }

    private func respond(_ task: WKURLSchemeTask, _ url: URL, _ data: Data, _ mime: String) {
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                   headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)",
                                                  "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"])!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }

    private func fail(_ task: WKURLSchemeTask, _ code: Int) {
        let url = task.request.url ?? URL(string: "lh://error")!
        task.didReceive(HTTPURLResponse(url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: nil)!)
        task.didFinish()
    }

    static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
