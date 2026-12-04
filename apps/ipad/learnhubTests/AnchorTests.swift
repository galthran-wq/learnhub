import PDFKit
import XCTest
@testable import learnhub

/// Quote anchors (0005): the S3 normaliser, prefix/suffix tie-breaks, "…" quotes, and anchors built from a
/// selection on the test book (Fixtures/book.pdf, made by scripts/make_book_pdf.py).
final class AnchorTests: XCTestCase {
    var doc: PDFDocument!

    override func setUpWithError() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "book", withExtension: "pdf", subdirectory: "Fixtures"))
        doc = try XCTUnwrap(PDFDocument(url: url))
    }

    func testSkeletonIgnoresCasePunctuationLigaturesAndSoftHyphens() {
        XCTAssertEqual(Skeleton("Eﬃcient  re\u{00AD}aders — FIND!").key, "efficientreadersfind")
        let text = Skeleton("The quick brown fox, the quick brown dog.")
        XCTAssertEqual(text.matches(Skeleton("QUICK brown")).count, 2)
        XCTAssertEqual(text.matches(Skeleton("uick brown")).count, 0, "matches must start on a word boundary")
        XCTAssertEqual(text.matches(Skeleton("uick brown"), aligned: false).count, 2)
    }

    func testLocateUsesPrefixAndSuffixOnlyToBreakTies() throws {
        let text = "Here the same phrase appears twice on one page. Only the prefix tells which one is meant, because the same phrase appears twice by design."
        let ambiguous = try XCTUnwrap(QuoteResolver.locate(text: text, exact: "the same phrase appears twice", prefix: nil, suffix: nil))
        XCTAssertLessThan(ambiguous.2, 0)
        let second = try XCTUnwrap(QuoteResolver.locate(text: text, exact: "the same phrase appears twice", prefix: "meant, because ", suffix: nil))
        XCTAssertEqual((text as NSString).substring(with: NSRange(location: second.0, length: second.1 - second.0)), "the same phrase appears twice")
        XCTAssertGreaterThan(second.0, 50)
        let first = try XCTUnwrap(QuoteResolver.locate(text: text, exact: "the same phrase appears twice", prefix: nil, suffix: " on one page"))
        XCTAssertLessThan(first.0, 20)
        let occ = try XCTUnwrap(QuoteResolver.locate(text: text, exact: "the same phrase appears twice", prefix: nil, suffix: nil, occurrence: 2))
        XCTAssertEqual(occ.0, second.0)
    }

    func testEllipsisQuoteCoversHeadToTail() throws {
        let text = "Short daily sessions beat rare marathons. Ten focused minutes with a few well chosen problems usually teach more."
        let r = try XCTUnwrap(QuoteResolver.locate(text: text, exact: "Short daily sessions … well chosen problems", prefix: nil, suffix: nil))
        XCTAssertEqual((text as NSString).substring(with: NSRange(location: r.0, length: r.1 - r.0)),
                       "Short daily sessions beat rare marathons. Ten focused minutes with a few well chosen problems")
    }

    func testSpaceInsensitiveFallback() throws {
        let text = "Spacedrepetition beats massed practice"   // PDFKit sometimes drops spaces
        XCTAssertNotNil(QuoteResolver.locate(text: text, exact: "spaced repetition beats", prefix: nil, suffix: nil))
    }

    func testResolveOnBookPages() throws {
        let p3 = try XCTUnwrap(doc.page(at: 2))
        guard case .found(_, _, let rects, _) = QuoteResolver.resolve(page: p3, exact: "every successful recall makes") else { return XCTFail("q1") }
        XCTAssertEqual(rects.count, 1)
        let d = QuoteResolver.toDisplay(rects[0], on: p3)
        XCTAssertEqual(d.minX, 236.44, accuracy: 1.0)
        XCTAssertEqual(d.maxX, 382.53, accuracy: 1.0)
        guard case .found(_, _, let r2, _) = QuoteResolver.resolve(page: p3, exact: "little easier to find the next") else { return XCTFail("q2") }
        XCTAssertEqual(r2.count, 2, "a quote across a line break gives one rect per line")
        let p9 = try XCTUnwrap(doc.page(at: 8))
        if case .ambiguous = QuoteResolver.resolve(page: p9, exact: "the same phrase appears twice") {} else { XCTFail("q6 should be ambiguous") }
        if case .notFound = QuoteResolver.resolve(page: p3, exact: "purple elephants compose sonnets about quantum gardening") {} else { XCTFail("bogus") }
        let p5 = try XCTUnwrap(doc.page(at: 4))
        if case .found = QuoteResolver.resolve(page: p5, exact: "Efficient readers find the first") {} else { XCTFail("ligatures") }
    }

    func testAnchorFromSelectionRoundTrips() throws {
        let p9 = try XCTUnwrap(doc.page(at: 8))
        guard case .found(_, let sel, _, _) = QuoteResolver.resolve(page: p9, exact: "the same phrase appears twice", prefix: "meant, because") else {
            return XCTFail("q5")
        }
        let a = try XCTUnwrap(QuoteAnchor.from(selection: sel, page: p9, pageIndex: 8, source: "book"))
        XCTAssertEqual(a.page, 9)
        XCTAssertEqual(a.quote, "the same phrase appears twice")
        XCTAssertTrue(a.prefix.hasSuffix("because "), a.prefix)
        XCTAssertLessThanOrEqual(a.prefix.count, 34)
        XCTAssertTrue(a.suffix.hasPrefix(" by design"), a.suffix)
        XCTAssertEqual(a.rects.count, 1)
        XCTAssertEqual(a.rects[0].count, 4)
        // the stored anchor resolves back to the same occurrence (the 2nd)
        guard case .found(let range, _, _, _) = QuoteResolver.resolve(page: p9, exact: a.quote, prefix: a.prefix, suffix: a.suffix) else {
            return XCTFail("round trip")
        }
        XCTAssertGreaterThan(range.location, 60)
        // and the stored rects map back to page space where the text is
        let back = QuoteResolver.rects(fromJSON: a.rects, on: p9)
        if case .found(_, _, let rects, _) = QuoteResolver.resolve(page: p9, exact: a.quote, prefix: a.prefix, suffix: a.suffix) {
            XCTAssertEqual(back[0].midX, rects[0].midX, accuracy: 0.5)
            XCTAssertEqual(back[0].midY, rects[0].midY, accuracy: 0.5)
        }
    }

    func testNoteSlug() {
        XCTAssertEqual(WorkspaceViewController.slug("Spaced repetition beats massed practice when"), "spaced-repetition-beats-massed-practice-when")
        XCTAssertEqual(WorkspaceViewController.slug("—"), "note")
    }
}
