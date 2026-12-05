import PencilKit
import UIKit

/// One ink layer: a book page (`ink/<source>/<page:04>`) or a note (`notes/…/<slug>`), its strokes in layer
/// coordinates (page display space or note column, pt) and its files (decision 0006):
/// - the `.pkdrawing` is written locally on every change (a few ms);
/// - after a pause in writing it is queued in the outbox, then the PNG and the sidecar are rendered in the
///   background and queued after it; erasing every stroke deletes all three files on the server;
/// - the server's version comes from the web app's file list (`ink_layout.shas`): changed elsewhere (an undo,
///   another install) and nothing waiting here → download it.
/// Panes that show the layer register as observers and re-assemble their canvas when it changes.
@MainActor
final class InkLayer {
    enum Kind: Equatable { case page(Int), note }

    let ctx: ProjectContext
    /// Base path of the files, without extension.
    let base: String
    let kind: Kind
    let store: InkStore
    private(set) var drawing = PKDrawing()
    /// Book page size in pt (from the layout); the PNG covers [0, 0, w, h].
    var pageSize: CGSize? {
        didSet { if let p = pageSize { let r = CGSize(width: (p.width * 100).rounded() / 100, height: (p.height * 100).rounded() / 100); if r != p { pageSize = r } } }
    }
    private(set) var dirty = false
    private var uploadWork: DispatchWorkItem?
    private var observers: [ObjectIdentifier: (InkLayer) -> Void] = [:]
    private(set) var downloads = 0
    private var syncing = false
    /// Called when the strokes change (notes: the web keeps writing room below the ink).
    var onChange: ((InkLayer) -> Void)?

    var paths: (drawing: String, png: String, json: String) { (base + ".pkdrawing", base + ".ink.png", base + ".ink.json") }

    init(ctx: ProjectContext, base: String) {
        self.ctx = ctx
        self.base = base
        let folder = (base as NSString).deletingLastPathComponent
        let name = (base as NSString).lastPathComponent
        if base.hasPrefix("ink/"), let n = Int(name) { kind = .page(n) } else { kind = .note }
        store = InkStore(directory: ctx.projectDir.appendingPathComponent(folder, isDirectory: true), layer: name)
        if case .page(let n) = kind {
            store.pageNumber = n
        } else {
            store.layerSpace = "note column (top-left origin)"
            store.renderBand = NoteGeometry.renderBand
        }
        if let d = store.load(0) { drawing = d }
    }

    var isEmpty: Bool { drawing.strokes.isEmpty }
    var bottom: CGFloat { isEmpty || drawing.bounds.isNull ? 0 : drawing.bounds.maxY }

    /// The server version our local file corresponds to (nil: none known), kept next to the file.
    private(set) var serverSha: String? {
        get { try? String(contentsOf: shaURL, encoding: .utf8) }
        set {
            if let v = newValue { try? v.write(to: shaURL, atomically: true, encoding: .utf8) } else { try? FileManager.default.removeItem(at: shaURL) }
        }
    }
    private var shaURL: URL { URL(fileURLWithPath: store.drawingURL(0).path + ".server-sha") }

    func observe(_ owner: AnyObject, _ f: @escaping (InkLayer) -> Void) { observers[ObjectIdentifier(owner)] = f }
    func unobserve(_ owner: AnyObject) { observers[ObjectIdentifier(owner)] = nil }

    private func notify(except: AnyObject?) {
        for (k, f) in observers where except.map({ ObjectIdentifier($0) != k }) ?? true { f(self) }
        onChange?(self)
    }

    // MARK: edits

    /// A change made on this iPad (a stroke, an erase, a lasso move, an undo). `source` is the pane it came from
    /// (it already shows it); other panes showing this layer re-assemble.
    func set(_ d: PKDrawing, from source: AnyObject?) {
        drawing = d
        dirty = true
        store.saveDrawing(d, pageIndex: 0)
        uploadWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.flush() }
        uploadWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + AppConfig.inkUploadDelay, execute: w)
        notify(except: source)
    }

    var waiting: Bool { dirty || uploadWork != nil }
    func flushIfDirty() { if waiting { flush() } }

    /// Queues the .pkdrawing, then renders the PNG + sidecar in the background and queues them after it. No strokes
    /// left: the three files are deleted on the server. `rendered` runs once the PNG is written (or skipped).
    func flush(rendered: (() -> Void)? = nil) {
        uploadWork?.cancel()
        uploadWork = nil
        dirty = false
        let d = drawing
        let p = ctx.project
        let outbox = ctx.outbox
        let paths = paths
        if let data = store.saveDrawing(d, pageIndex: 0) {
            outbox.enqueuePut(project: p, path: paths.drawing, data: data)
            let size: CGSize? = kind == .note ? NoteGeometry.inkExtent(strokeBounds: d.bounds) : pageSize
            guard let size else { rendered?(); return }   // page size not known yet: rendered on the next flush
            // captures the outbox, not self: the layer may be gone before the render finishes
            store.savePNG(d, pageIndex: 0, pageSize: size) { png, json in
                if let png, let json {
                    outbox.enqueuePut(project: p, path: paths.png, data: png)
                    outbox.enqueuePut(project: p, path: paths.json, data: json)
                }
                rendered?()
            }
        } else {
            if serverSha != nil || ctx.pending(paths.drawing) {
                for path in [paths.drawing, paths.png, paths.json] { outbox.enqueueDelete(project: p, path: path) }
            }
            rendered?()
        }
    }

    /// The outbox acknowledged a write of one of our files.
    func sent(_ item: OutboxItem) {
        guard item.path == paths.drawing else { return }
        serverSha = item.kind == .delete ? nil : ctx.transport.version(ctx.project, item.path)
    }

    // MARK: server

    /// The web app's file list says the server has `remote` (nil: no file there). Takes the server's drawing when it
    /// changed there and nothing is waiting here; re-sends local ink the server never got. The list can lag behind
    /// our own uploads, so a difference is checked against the server itself before anything is replaced.
    func sync(remote: String?) {
        guard !syncing, !waiting, !ctx.pending(paths.drawing) else { return }
        if remote == serverSha {
            if remote != nil, store.pngIsStale(0), !isEmpty, pageSizeKnown { flush() }   // killed before the PNG render
            checked = remote
            return
        }
        if remote == nil, serverSha == nil {
            if !isEmpty, pageSizeKnown { flush() }   // local ink the server never got
            return
        }
        guard remote != checked else { return }   // this (stale) list was checked already
        checked = remote
        syncing = true
        let p = ctx.project, path = paths.drawing
        Task {
            defer { self.syncing = false }
            let got: (data: Data, sha: String)?
            do { got = try await self.ctx.api.getFile(p, path) } catch { self.checked = nil; return }
            guard !self.waiting, !self.ctx.pending(path) else { return }
            if let got {
                self.ctx.transport.setVersion(p, path, got.sha)
                guard got.sha != self.serverSha, let d = try? PKDrawing(data: got.data) else { return }
                self.store.writeDownloaded(got.data, pageIndex: 0)
                self.serverSha = got.sha
                self.downloads += 1
                self.drawing = d
                self.notify(except: nil)
            } else if self.serverSha != nil {
                // deleted on the server and not edited here since
                self.store.remove(0)
                self.serverSha = nil
                self.ctx.transport.setVersion(p, path, nil)
                self.drawing = PKDrawing()
                self.notify(except: nil)
            }
        }
    }
    /// The last server version from the web's list that was checked against the server.
    private var checked: String??

    private var pageSizeKnown: Bool { kind == .note || pageSize != nil }
}

/// The ink layers of every project the web app has shown, by project and base path. Layers are created when a pane
/// needs them: the server or the disk has ink for them, or a stroke lands on them.
@MainActor
final class InkLayers {
    private var layers: [String: InkLayer] = [:]
    private var contexts: [String: ProjectContext] = [:]
    private var scanned: Set<String> = []
    let api: API
    let outbox: Outbox
    let transport: APIOutboxTransport
    var onLayerChange: ((InkLayer) -> Void)?

    init(api: API, outbox: Outbox, transport: APIOutboxTransport) {
        self.api = api
        self.outbox = outbox
        self.transport = transport
        outbox.onSent = { [weak self] item in
            MainActor.assumeIsolated {
                guard let self else { return }
                let base = item.path.replacingOccurrences(of: ".pkdrawing", with: "")
                self.layers[item.project + "\u{0}" + base]?.sent(item)
            }
        }
    }

    func context(_ project: String) -> ProjectContext {
        if let c = contexts[project] { return c }
        let c = ProjectContext(api: api, project: project, outbox: outbox, transport: transport)
        contexts[project] = c
        return c
    }

    func existing(_ project: String, _ base: String) -> InkLayer? { layers[project + "\u{0}" + base] }

    func layer(_ project: String, _ base: String) -> InkLayer {
        let k = project + "\u{0}" + base
        if let l = layers[k] { return l }
        let l = InkLayer(ctx: context(project), base: base)
        l.onChange = { [weak self] l in self?.onLayerChange?(l) }
        layers[k] = l
        return l
    }

    /// Base paths under `folder` (e.g. `ink/<source>`) that have a local drawing (scanned once per folder).
    func localLayers(_ project: String, folder: String) -> [String] {
        let k = project + "\u{0}" + folder
        let dir = context(project).projectDir.appendingPathComponent(folder, isDirectory: true)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        scanned.insert(k)
        return names.filter { $0.hasSuffix(".pkdrawing") }.map { folder + "/" + String($0.dropLast(".pkdrawing".count)) }
    }

    var all: [InkLayer] { Array(layers.values) }

    func flushAll() { for l in layers.values { l.flushIfDirty() } }
}
