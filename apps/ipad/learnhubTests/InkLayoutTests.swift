import PencilKit
import XCTest
@testable import learnhub

/// The `ink_layout` report (contract 11 §iPad bridge "Ink") and the stroke identity used to split the canvas back
/// into layers.
final class InkLayoutTests: XCTestCase {
    func testParsesPagesAndNotes() throws {
        let o: [String: Any] = [
            "id": "reader:pane1:book", "project": "ci", "rect": [0, 48, 590, 700], "content": [590, 4200], "scroll": [0, 120],
            "scale": 1.5, "zoomable": true,
            "pages": ["prefix": "ink/book/", "first": 9, "rects": [28, 20, 918, 1188, 28, 1222, 918, 1188]],
            "surfaces": [["layer": "notes/a/b", "kind": "note", "rect": [10, 0, 1080, 3000]]],
            "shas": ["ink/book/0010": "abc"],
        ]
        let r = try XCTUnwrap(InkScrollerReport(o))
        XCTAssertEqual(r.surfaces.map(\.layer), ["ink/book/0009", "ink/book/0010", "notes/a/b"])
        XCTAssertEqual(r.surfaces[1].rect, CGRect(x: 28, y: 1222, width: 918, height: 1188))
        XCTAssertEqual(r.origin(r.surfaces[1]), CGPoint(x: 28 / 1.5, y: 1222 / 1.5))
        XCTAssertEqual(r.shas?["ink/book/0010"], "abc")
        XCTAssertTrue(r.zoomable)
        XCTAssertEqual(r.scroll, CGPoint(x: 0, y: 120))
        XCTAssertNil(InkScrollerReport(["id": "x"]))
    }

    func testStrokeSignatureSurvivesATranslationRoundTrip() {
        let p = PKStrokePath(controlPoints: [PKStrokePoint(location: .zero, timeOffset: 0, size: CGSize(width: 2, height: 2), opacity: 1, force: 1, azimuth: 0, altitude: 1),
                                             PKStrokePoint(location: CGPoint(x: 10, y: 5), timeOffset: 0.01, size: CGSize(width: 2, height: 2), opacity: 1, force: 1, azimuth: 0, altitude: 1)],
                             creationDate: Date())
        var s = PKStroke(ink: PKInk(.pen, color: .black), path: p)
        let a = StrokeSig(s)
        s.transform = s.transform.concatenating(CGAffineTransform(translationX: 18.6666, y: 815.3333))
        let moved = StrokeSig(s)
        XCTAssertNotEqual(a, moved)
        s.transform = s.transform.concatenating(CGAffineTransform(translationX: -18.6666, y: -815.3333))
        XCTAssertEqual(StrokeSig(s), a)
    }

    /// Only the eraser and the lasso take strokes out of a layer; a change that only adds never counts as a loss.
    func testStrokeLossAndTheToolsThatMayRemove() {
        func sig(_ x: CGFloat, _ d: TimeInterval) -> StrokeSig {
            let p = PKStrokePath(controlPoints: [PKStrokePoint(location: CGPoint(x: x, y: 0), timeOffset: 0, size: CGSize(width: 2, height: 2), opacity: 1, force: 1, azimuth: 0, altitude: 1)],
                                 creationDate: Date(timeIntervalSinceReferenceDate: d))
            return StrokeSig(PKStroke(ink: PKInk(.pen, color: .black), path: p))
        }
        let a = sig(1, 1), b = sig(2, 2), c = sig(3, 3)
        XCTAssertFalse(PaneInk.losesStrokes(old: [a, b], new: [a, b, c]), "a stroke added")
        XCTAssertFalse(PaneInk.losesStrokes(old: [a, b], new: [b, a]), "same strokes")
        XCTAssertTrue(PaneInk.losesStrokes(old: [a, b], new: [a]), "a stroke gone")
        XCTAssertTrue(PaneInk.losesStrokes(old: [a, b], new: []), "all gone")
        XCTAssertTrue(PaneInk.losesStrokes(old: [a, a], new: [a, c]), "multiset: one of two equal strokes gone")
        XCTAssertFalse(PaneInk.losesStrokes(old: [], new: []))
        XCTAssertTrue(PaneInk.toolRemovesStrokes("eraser"))
        XCTAssertTrue(PaneInk.toolRemovesStrokes("lasso"))
        XCTAssertFalse(PaneInk.toolRemovesStrokes("pen"))
        XCTAssertFalse(PaneInk.toolRemovesStrokes("highlighter"))
        XCTAssertFalse(PaneInk.toolRemovesStrokes("select"))
    }

    func testHexColours() {
        XCTAssertNotNil(UIColor(hex: "#dc2626"))
        XCTAssertNil(UIColor(hex: "red"))
    }
}
