import XCTest
@testable import learnhub

/// The outbox (0020): in order, retried until acknowledged, newest bytes win, survives a restart.
@MainActor
final class OutboxTests: XCTestCase {
    final class FakeTransport: OutboxTransport {
        var script: [OutboxResult] = []     // results to return, in order; .done once exhausted
        var sent: [(OutboxItem, Data?)] = []
        var gate: CheckedContinuation<Void, Never>?
        var holdNext = false

        func send(_ item: OutboxItem, body: Data?) async -> OutboxResult {
            if holdNext {
                holdNext = false
                await withCheckedContinuation { gate = $0 }
            }
            sent.append((item, body))
            return script.isEmpty ? .done : script.removeFirst()
        }
    }

    var dir: URL!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("outbox-\(UUID().uuidString)")
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: dir)
    }

    private func waitUntil(_ timeout: TimeInterval = 10, _ cond: () -> Bool) async {
        let end = Date().addingTimeInterval(timeout)
        while !cond() && Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    func testSendsInOrderAndRetriesUntilAcknowledged() async {
        let t = FakeTransport()
        t.script = [.retry("offline"), .retry("offline"), .done]
        let o = Outbox(dir: dir)
        o.baseBackoff = 0.05
        o.transport = t
        o.enqueuePut(project: "p", path: "ink/b/0001.pkdrawing", data: Data("d1".utf8))
        o.enqueuePut(project: "p", path: "ink/b/0001.ink.png", data: Data("png".utf8))
        o.enqueueRecords(project: "p", path: "annotations/b.jsonl", ops: [["op": "add", "id": "a1", "record": ["kind": "highlight"]]])
        await waitUntil { o.pendingCount == 0 }
        XCTAssertEqual(o.pendingCount, 0)
        XCTAssertEqual(t.sent.map { $0.0.path }, ["ink/b/0001.pkdrawing", "ink/b/0001.pkdrawing", "ink/b/0001.pkdrawing",
                                                  "ink/b/0001.ink.png", "annotations/b.jsonl"])
        XCTAssertEqual(t.sent[0].1, Data("d1".utf8))
    }

    func testNewerWriteReplacesQueuedOneInPlace() async {
        let t = FakeTransport()
        t.holdNext = true
        let o = Outbox(dir: dir)
        o.transport = t
        o.enqueuePut(project: "p", path: "a", data: Data("a1".utf8))     // in flight (held)
        await waitUntil { t.gate != nil }
        o.enqueuePut(project: "p", path: "b", data: Data("b1".utf8))
        o.enqueuePut(project: "p", path: "a", data: Data("a2".utf8))     // a is in flight: appended
        o.enqueuePut(project: "p", path: "b", data: Data("b2".utf8))     // b is queued: replaced in place
        XCTAssertEqual(o.items.map(\.path), ["a", "b", "a"])
        t.gate?.resume()
        await waitUntil { o.pendingCount == 0 }
        XCTAssertEqual(t.sent.map { String(data: $0.1 ?? Data(), encoding: .utf8)! }, ["a1", "b2", "a2"])
    }

    func testDropAndUnauthorized() async {
        let t = FakeTransport()
        t.script = [.drop("bad"), .unauthorized]
        let o = Outbox(dir: dir)
        o.transport = t
        o.enqueueRecords(project: "p", path: "annotations/x.jsonl", ops: [["op": "update", "id": "gone", "record": [:]]])
        o.enqueuePut(project: "p", path: "ink/x/0001.pkdrawing", data: Data("x".utf8))
        await waitUntil { o.blocked }
        XCTAssertTrue(o.blocked)
        XCTAssertEqual(o.dropped.count, 1)
        XCTAssertEqual(o.pendingCount, 1, "the write waits for a new login")
        o.resume()
        await waitUntil { o.pendingCount == 0 }
        XCTAssertEqual(o.pendingCount, 0)
    }

    func testQueueSurvivesRestartAndPendingOpsAreVisible() async {
        let o = Outbox(dir: dir)   // no transport: nothing is sent
        o.enqueuePut(project: "p", path: "ink/b/0003.pkdrawing", data: Data("ink".utf8))
        o.enqueueRecords(project: "p", path: "annotations/b.jsonl", ops: [["op": "add", "id": "a9", "record": ["kind": "highlight", "color": "green"]]])
        let o2 = Outbox(dir: dir)
        XCTAssertEqual(o2.pendingCount, 2)
        XCTAssertEqual(o2.body(of: o2.items[0]), Data("ink".utf8))
        let ops = o2.pendingOps(project: "p", path: "annotations/b.jsonl")
        XCTAssertEqual(ops.count, 1)
        var recs: [[String: Any]] = [["id": "a1", "color": "yellow"]]
        AnnotationStore.apply(ops + [["op": "update", "id": "a1", "record": ["color": "blue"]], ["op": "delete", "id": "zz"]], to: &recs)
        XCTAssertEqual(recs.count, 2)
        XCTAssertEqual(recs[0]["color"] as? String, "blue")
        XCTAssertEqual(recs[1]["id"] as? String, "a9")
    }
}
