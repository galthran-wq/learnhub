import XCTest
@testable import learnhub

/// Runs the API client and the outbox against the CI test server (apps/server on localhost:8000,
/// seeded by testserver/seed.py). Skipped when no server is running.
@MainActor
final class ServerIntegrationTests: XCTestCase {
    static let base = URL(string: "http://localhost:8000")!
    static let password = "ci-password"
    var api: API!

    override func setUp() async throws {
        let probe = API(base: Self.base, token: nil, device: "unit")
        do { _ = try await probe.call("GET", "api/health") } catch { throw XCTSkip("no test server on \(Self.base)") }
        api = API(base: Self.base, token: nil, device: "ipad-unit")
        _ = try await api.deviceLogin(password: Self.password, totp: "", name: "unit tests")
    }

    private func waitUntil(_ timeout: TimeInterval = 15, _ cond: () async -> Bool) async {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if await cond() { return }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    func testLoginProjectsAndSources() async throws {
        let ok = try await api.me()
        XCTAssertTrue(ok)
        let projects = try await api.projects()
        XCTAssertTrue(projects.contains { $0.id == "ci" })
        let sources = try await api.sources("ci")
        let book = try XCTUnwrap(sources.first { $0.id == "book" })
        XCTAssertEqual(book.status, "ready")
        let wrong = API(base: Self.base, token: nil, device: "x")
        do {
            _ = try await wrong.deviceLogin(password: "nope", totp: "", name: "x")
            XCTFail("wrong password must fail")
        } catch let e as APIError { XCTAssertEqual(e.status, 401) }
    }

    func testUploadSameBookAgainReturnsExisting() async throws {
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "book", withExtension: "pdf", subdirectory: "Fixtures"))
        let s = try await api.uploadSource("ci", fileURL: fixture)
        XCTAssertEqual(s.id, "book")
    }

    func testOutboxWritesFilesAndRecordsWithVersions() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ob-\(UUID().uuidString)")
        let o = Outbox(dir: dir)
        let t = APIOutboxTransport(api: api)
        o.transport = t
        let path = "ink/unit-\(UUID().uuidString.prefix(6))/0001.pkdrawing"
        o.enqueuePut(project: "ci", path: path, data: Data("v1".utf8))
        await waitUntil { o.pendingCount == 0 }
        let v1 = try await api.getFile("ci", path)
        XCTAssertEqual(v1?.data, Data("v1".utf8))
        // someone else's version on the server: the iPad's ink still wins (412 → retry with the new sha)
        let cur = try await api.getFile("ci", path)
        let curSha = try XCTUnwrap(cur).sha
        _ = try await api.putFile("ci", path, data: Data("other".utf8), ifMatch: curSha)
        o.enqueuePut(project: "ci", path: path, data: Data("v2".utf8))
        await waitUntil { o.pendingCount == 0 }
        let v2 = try await api.getFile("ci", path)
        XCTAssertEqual(v2?.data, Data("v2".utf8))
        o.enqueueDelete(project: "ci", path: path)
        await waitUntil { o.pendingCount == 0 }
        let gone = try await api.getFile("ci", path)
        XCTAssertNil(gone)

        let file = "annotations/unit-\(UUID().uuidString.prefix(6)).jsonl"
        o.enqueueRecords(project: "ci", path: file, ops: [["op": "add", "id": "a1", "record": ["kind": "highlight", "color": "yellow",
                                                                                                "anchor": ["page": 3, "quote": "every successful recall makes"]]]])
        o.enqueueRecords(project: "ci", path: file, ops: [["op": "update", "id": "a1", "record": ["color": "green"]]])
        o.enqueueRecords(project: "ci", path: file, ops: [["op": "add", "id": "a1", "record": ["kind": "highlight", "color": "green",
                                                                                                "anchor": ["page": 3, "quote": "every successful recall makes"]]]])   // a retry: same id replaces
        await waitUntil { o.pendingCount == 0 }
        let fetched = try await api.getFile("ci", file)
        let recs = parseJSONL(try XCTUnwrap(fetched).data)
        XCTAssertEqual(recs.count, 1)
        XCTAssertEqual(recs[0]["color"] as? String, "green")
        XCTAssertEqual(o.dropped.count, 0)
    }
}
