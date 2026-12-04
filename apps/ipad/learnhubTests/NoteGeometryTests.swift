import CoreGraphics
import PencilKit
import XCTest
@testable import learnhub

/// Note ink (0017, contract §Notes "Note ink"; ported from spike S8): the note <-> view mapping the overlay
/// relies on, the ink PNG extent, the canvas size, the ink file paths, and the PNG/sidecar written for a note
/// layer (0006 rules in note coordinates).
final class NoteGeometryTests: XCTestCase {
    func testFitZoomForIPadWidths() {
        // 13" portrait / landscape, iPad mini portrait, a third of a 13" landscape in Split View.
        XCTAssertEqual(NoteGeometry.fitZoom(viewWidth: 1032), 1032.0 / 720, accuracy: 1e-9)
        XCTAssertEqual(NoteGeometry.fitZoom(viewWidth: 1376), 1376.0 / 720, accuracy: 1e-9)
        XCTAssertEqual(NoteGeometry.fitZoom(viewWidth: 744), 744.0 / 720, accuracy: 1e-9)
        XCTAssertEqual(NoteGeometry.fitZoom(viewWidth: 720), 1, accuracy: 1e-9)
        XCTAssertLessThan(NoteGeometry.fitZoom(viewWidth: 507), 1)
    }

    func testRoundTrip() {
        let g = NoteGeometry(zoom: 1.4333, contentOffset: CGPoint(x: 12.5, y: 3071.25))
        for p in [CGPoint.zero, CGPoint(x: 720, y: 0), CGPoint(x: 360.25, y: 2222.75), CGPoint(x: 1, y: 9999)] {
            let back = g.notePoint(g.viewPoint(p))
            XCTAssertEqual(back.x, p.x, accuracy: 1e-9)
            XCTAssertEqual(back.y, p.y, accuracy: 1e-9)
        }
    }

    func testSameNoteYSamePlaceAfterScroll() {
        // Scrolling moves every note point by the same view distance: ink and text move together.
        let z: CGFloat = 1032.0 / 720
        let a = NoteGeometry(zoom: z, contentOffset: .zero)
        let b = NoteGeometry(zoom: z, contentOffset: CGPoint(x: 0, y: 1500))
        let p = CGPoint(x: 56, y: 1800)
        XCTAssertEqual(a.viewPoint(p).y - b.viewPoint(p).y, 1500, accuracy: 1e-9)
        XCTAssertEqual(b.viewRect(CGRect(x: 56, y: 1800, width: 48, height: 23)).height, 23 * z, accuracy: 1e-9)
    }

    func testOffsetShowingPoint() {
        let z: CGFloat = 2.8667
        let p = CGPoint(x: 80, y: 1234)
        let v = CGPoint(x: 516, y: 600)
        let o = NoteGeometry.offset(showing: p, at: v, zoom: z)
        let g = NoteGeometry(zoom: z, contentOffset: o)
        XCTAssertEqual(g.viewPoint(p).x, v.x, accuracy: 1e-9)
        XCTAssertEqual(g.viewPoint(p).y, v.y, accuracy: 1e-9)
    }

    func testInkExtent() {
        XCTAssertEqual(NoteGeometry.inkExtent(strokeBounds: .null), CGSize(width: 720, height: 1))
        XCTAssertEqual(NoteGeometry.inkExtent(strokeBounds: CGRect(x: 40, y: 100, width: 80, height: 10.2)), CGSize(width: 720, height: 113))
        XCTAssertEqual(NoteGeometry.inkExtent(strokeBounds: CGRect(x: 0, y: 3000, width: 10, height: 0)), CGSize(width: 720, height: 3002))
    }

    func testCanvasContentSizeKeepsWritingRoom() {
        let z: CGFloat = 1032.0 / 720
        // a short note: the canvas still covers the ink and the writing room below it
        let s = NoteGeometry.canvasContentSize(webContentSize: CGSize(width: 1032, height: 900), zoom: z, inkBottom: 1500)
        XCTAssertEqual(s.width, 1032, accuracy: 1e-9)
        XCTAssertEqual(s.height, (1500 + 480) * z, accuracy: 1e-9)
        // a long note: the web view's size wins
        let l = NoteGeometry.canvasContentSize(webContentSize: CGSize(width: 1032, height: 9000), zoom: z, inkBottom: 100)
        XCTAssertEqual(l.height, 9000)
    }

    func testInkPaths() {
        let p = NoteGeometry.inkPaths(note: "notes/ch03/recursion.md")
        XCTAssertEqual(p?.drawing, "notes/ch03/recursion.pkdrawing")
        XCTAssertEqual(p?.png, "notes/ch03/recursion.ink.png")
        XCTAssertEqual(p?.json, "notes/ch03/recursion.ink.json")
        XCTAssertEqual(NoteGeometry.inkPaths(note: "notes/a.md")?.drawing, "notes/a.pkdrawing")
        for bad in ["maps/a.md", "notes/a.txt", "notes/.md", "notes/../x.md", "notes//a.md", "notes/./a.md"] {
            XCTAssertNil(NoteGeometry.inkPaths(note: bad), bad)
        }
    }

    func testDrift() {
        XCTAssertEqual(NoteGeometry.drift([.zero, CGPoint(x: 3, y: 4)], [.zero, .zero]), 5)
        XCTAssertEqual(NoteGeometry.drift([], []), 0)
    }

    /// The PNG covers [0, 0, 720, h] at scale 3 and a stroke lands at its note coordinates in it.
    func testNoteInkPNGIsInNoteCoordinates() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("s8-unit-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = InkStore(directory: dir, layer: "n")
        store.layerSpace = "note"
        store.renderBand = NoteGeometry.renderBand
        let a = CGPoint(x: 100, y: 400), b = CGPoint(x: 300, y: 400)
        let pts = (0...50).map { i -> PKStrokePoint in
            let t = CGFloat(i) / 50
            return PKStrokePoint(location: CGPoint(x: a.x + (b.x - a.x) * t, y: a.y), timeOffset: Double(i) * 0.01,
                                 size: CGSize(width: 6, height: 6), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        let d = PKDrawing(strokes: [PKStroke(ink: PKInk(.pen, color: .black), path: PKStrokePath(controlPoints: pts, creationDate: Date()))])
        store.saveDrawing(d, pageIndex: 0)
        let extent = NoteGeometry.inkExtent(strokeBounds: d.bounds)
        let done = expectation(description: "png")
        store.savePNG(d, pageIndex: 0, pageSize: extent) { png, json in
            XCTAssertNotNil(png)
            XCTAssertNotNil(json)
            done.fulfill()
        }
        wait(for: [done], timeout: 20)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.drawingURL(0).path))
        let img = try XCTUnwrap(UIImage(contentsOfFile: store.pngURL(0).path)?.cgImage)
        XCTAssertEqual(img.width, 720 * 3)
        XCTAssertEqual(img.height, Int(extent.height) * 3)
        let meta = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: store.jsonURL(0))) as? [String: Any])
        XCTAssertEqual(meta["w"] as? Double, 720)
        XCTAssertEqual(meta["h"] as? Double, Double(extent.height))
        XCTAssertEqual(meta["scale"] as? Double, 3)
        XCTAssertEqual(meta["layer"] as? String, "n")
        XCTAssertEqual(meta["space"] as? String, "note")
        XCTAssertNil(meta["page"])
        // Alpha at the stroke's middle (200, 400) is ink; 30 pt above it is empty.
        func alpha(_ x: Int, _ y: Int) -> UInt8 {
            var px = [UInt8](repeating: 0, count: 4)
            let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.draw(img, in: CGRect(x: -x, y: y - img.height + 1, width: img.width, height: img.height))
            return px[3]
        }
        XCTAssertGreaterThan(alpha(600, 1200), 200)
        XCTAssertEqual(alpha(600, 1110), 0)
    }

    /// Long notes render in bands (texture limit); a stroke across a band boundary has no gap.
    func testBandedRenderHasNoSeam() throws {
        let a = CGPoint(x: 360, y: 1900), b = CGPoint(x: 360, y: 2100)
        let pts = (0...50).map { i -> PKStrokePoint in
            let t = CGFloat(i) / 50
            return PKStrokePoint(location: CGPoint(x: a.x, y: a.y + (b.y - a.y) * t), timeOffset: Double(i) * 0.01,
                                 size: CGSize(width: 6, height: 6), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        let d = PKDrawing(strokes: [PKStroke(ink: PKInk(.pen, color: .black), path: PKStrokePath(controlPoints: pts, creationDate: Date()))])
        let data = try XCTUnwrap(InkStore.renderPNG(d, pageSize: CGSize(width: 720, height: 2200), scale: 3, band: 2000))
        let img = try XCTUnwrap(UIImage(data: data)?.cgImage)
        XCTAssertEqual(img.width, 2160)
        XCTAssertEqual(img.height, 6600)
        var minAlpha: UInt8 = 255
        for y in 5994...6006 {
            var px = [UInt8](repeating: 0, count: 4)
            let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.draw(img, in: CGRect(x: -1080, y: y - img.height + 1, width: img.width, height: img.height))
            minAlpha = min(minAlpha, px[3])
        }
        XCTAssertGreaterThan(minAlpha, 200, "seam at the band boundary")
    }
}
