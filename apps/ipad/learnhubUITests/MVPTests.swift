import XCTest

/// End-to-end tests of the iPad app v1 against the CI test server (apps/server on localhost:8000, seeded with
/// project `ci`, sources `book` (12 pages) and `sample`, and the web panel test double testserver/webstub).
/// Checks are made on the server: "highlights and ink made in the simulator appear in the browser" (M4).
final class MVPTests: XCTestCase {
    let server = TestServer()
    var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        try server.login()
    }

    override func tearDown() {
        server.disconnect()
        super.tearDown()
    }

    func launch(reset: Bool = false, anyInput: Bool = false, keepLayout: Bool = false) {
        app = XCUIApplication()
        app.launchArguments = ["-uiTest", "-serverURL", TestServer.base.absoluteString, "-deviceName", TestServer.device,
                               "-inkUploadDelay", "0.5", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        if reset { app.launchArguments += ["-resetState", "YES"] }
        if anyInput { app.launchArguments += ["-uiTestAnyInput", "YES"] }
        if !keepLayout { app.launchArguments += ["-resetLayout", "YES"] }
        app.launch()
    }

    var status: [String: Any] {
        let el = app.staticTexts["debugStatus"]
        guard el.waitForExistence(timeout: 5), let v = el.value as? String,
              let o = try? JSONSerialization.jsonObject(with: Data(v.utf8)) as? [String: Any] else { return [:] }
        return o
    }

    @discardableResult
    func waitStatus(_ timeout: TimeInterval = 15, _ cond: ([String: Any]) -> Bool) -> [String: Any] {
        let end = Date().addingTimeInterval(timeout)
        var s: [String: Any] = [:]
        while Date() < end {
            s = status
            if cond(s) { return s }
            Thread.sleep(forTimeInterval: 0.3)
        }
        return s
    }

    func jsonText(_ o: [String: Any]) -> String {
        (try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? "\(o)"
    }

    func debug(_ cmd: String) {
        let f = app.textFields["dbgCmd"]
        XCTAssertTrue(f.waitForExistence(timeout: 5))
        f.tap()
        f.typeText(cmd + "\n")
    }

    func loginIfNeeded() {
        let pw = app.secureTextFields["passwordField"]
        if pw.waitForExistence(timeout: 4) {
            let server = app.textFields["serverField"]
            if (server.value as? String) != TestServer.base.absoluteString {
                server.tap()
                server.press(forDuration: 1.0)
                if app.menuItems["Select All"].waitForExistence(timeout: 2) { app.menuItems["Select All"].tap() }
                server.typeText(TestServer.base.absoluteString)
            }
            pw.tap()
            pw.typeText(TestServer.password)
            app.buttons["loginButton"].tap()
        }
    }

    /// Login (if needed) → project `ci` → source.
    func openSource(_ id: String = "book") {
        loginIfNeeded()
        let project = app.buttons["project-ci"].exists ? app.buttons["project-ci"] : app.staticTexts["project-ci"]
        if project.waitForExistence(timeout: 20) { project.tap() }
        let src = app.buttons["source-\(id)"]
        XCTAssertTrue(src.waitForExistence(timeout: 20), "source list shows \(id)")
        src.tap()
        let pdf = app.descendants(matching: .any)["pdfView"].firstMatch
        XCTAssertTrue(pdf.waitForExistence(timeout: 30))
        let s = waitStatus(30) { ($0["ready"] as? Bool) == true && ($0["source"] as? String) == id }
        XCTAssertEqual(s["ready"] as? Bool, true, "PDF downloaded and opened: \(s)")
    }

    // MARK: 1. login, project, source, PDF from the server

    func test1_LoginOpenBookFromServer() throws {
        launch(reset: true)
        let pw = app.secureTextFields["passwordField"]
        XCTAssertTrue(pw.waitForExistence(timeout: 15), "fresh install shows the login screen")
        shot(app, "1a-login")
        pw.tap()
        pw.typeText("wrong-password")
        app.buttons["loginButton"].tap()
        XCTAssertTrue(app.staticTexts["loginError"].waitForExistence(timeout: 10))
        pw.tap()
        pw.press(forDuration: 1.0)
        if app.menuItems["Select All"].waitForExistence(timeout: 2) { app.menuItems["Select All"].tap() }
        pw.typeText(TestServer.password)
        app.buttons["loginButton"].tap()
        let project = app.staticTexts["project-ci"].exists ? app.staticTexts["project-ci"] : app.buttons["project-ci"]
        _ = project.waitForExistence(timeout: 20)
        shot(app, "1b-projects")
        openSource("book")
        XCTAssertEqual(app.descendants(matching: .any)["pdfView"].firstMatch.value as? String, "pages:12")
        let s = waitStatus(15) { ($0["connected"] as? Bool) == true }
        XCTAssertEqual(s["connected"] as? Bool, true, "live channel connected: \(s)")
        shot(app, "1c-workspace")
        // the device session exists on the server
        let sessions = try server.call("GET", "api/auth/sessions").json as? [[String: Any]] ?? []
        XCTAssertTrue(sessions.contains { ($0["kind"] as? String) == "device" && (($0["name"] as? String) ?? "").contains("ipad-ci") })
    }

    // MARK: 2. highlights and comments as records

    func test2_HighlightFromSelectionReachesServer() throws {
        launch()
        openSource("book")
        debug("goto 3")
        _ = waitStatus { ($0["page"] as? Int) == 3 }

        // a finger long-press + drag selects text (draw mode: the Pencil would draw)
        let pdf = app.descendants(matching: .any)["pdfView"].firstMatch
        let f = pdf.frame
        let scale = f.width / 612.0
        let start = pdf.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 160 * scale, dy: 120 * scale))
        let end = pdf.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 330 * scale, dy: 121 * scale))
        start.press(forDuration: 1.0, thenDragTo: end)
        let sel = waitStatus(5) { !(($0["selection"] as? String) ?? "").isEmpty }
        attach("2-selection-by-gesture", "\(sel["selection"] ?? "")")
        shot(app, "2a-selection-gesture")

        // a known quote, then Highlight from the selection menu (toolbar button as fallback)
        debug("select 3 every successful recall makes")
        _ = waitStatus(5) { ($0["selection"] as? String) == "every successful recall makes" }
        shot(app, "2b-selection-menu")
        let item = [app.menuItems["Highlight"], app.buttons["Highlight"]].first { $0.waitForExistence(timeout: 3) }
        if let item { item.tap() } else { app.buttons["highlightButton"].tap() }
        attach("2-highlight-path", item == nil ? "toolbar" : "menu")

        let recs = server.wait(20, { self.server.records("annotations/book.jsonl") }) { r in
            r.contains { (($0["anchor"] as? [String: Any])?["quote"] as? String) == "every successful recall makes" }
        } ?? []
        let rec = try XCTUnwrap(recs.first { (($0["anchor"] as? [String: Any])?["quote"] as? String) == "every successful recall makes" },
                                "highlight on the server: \(recs)")
        attach("2-record", "\(rec)")
        XCTAssertEqual(rec["kind"] as? String, "highlight")
        XCTAssertEqual(rec["author"] as? String, "you")
        let anchor = try XCTUnwrap(rec["anchor"] as? [String: Any])
        XCTAssertEqual(anchor["page"] as? Int, 3)
        XCTAssertTrue((anchor["prefix"] as? String ?? "").hasSuffix("because "), "\(anchor)")
        XCTAssertTrue((anchor["suffix"] as? String ?? "").hasPrefix(" the memory"), "\(anchor)")
        let rects = try XCTUnwrap(anchor["rects"] as? [[Double]])
        XCTAssertEqual(rects.count, 1)
        XCTAssertEqual(rects[0][0], 236.44, accuracy: 1.5)
        XCTAssertEqual(rects[0][2], 382.53, accuracy: 1.5)
        shot(app, "2c-highlighted")

        // a highlight added on the "PC" shows up live in the reader
        let id = "ann_pc_\(Int(Date().timeIntervalSince1970))"
        let before = (status["annotations"] as? Int) ?? 0
        try server.call("POST", "api/p/ci/records/annotations/book.jsonl", json: ["op": "add", "id": id, "record": [
            "kind": "highlight", "color": "green", "author": "you", "created": "2026-12-04T12:00:00Z",
            "anchor": ["page": 3, "quote": "a little easier to find the next time"]]])
        let after = waitStatus(10) { (($0["annotations"] as? Int) ?? 0) > before }
        XCTAssertGreaterThan((after["annotations"] as? Int) ?? 0, before, "file_changed → reload")

        // the annotation list
        app.buttons["annotationsButton"].tap()
        XCTAssertTrue(app.buttons["annotationRow-3"].firstMatch.waitForExistence(timeout: 5))
        shot(app, "2d-annotation-list")
        app.buttons["annotationRow-3"].firstMatch.tap()
        _ = waitStatus { ($0["page"] as? Int) == 3 }
    }

    // MARK: 3. ink: .pkdrawing, then PNG + sidecar, uploaded

    func test3_InkIsSavedAndUploaded() throws {
        launch(anyInput: true)
        openSource("book")
        debug("goto 2")
        _ = waitStatus { ($0["page"] as? Int) == 2 }
        Thread.sleep(forTimeInterval: 1)
        let pdf = app.descendants(matching: .any)["pdfView"].firstMatch
        let a = pdf.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
        let b = pdf.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5))
        a.press(forDuration: 0.1, thenDragTo: b)
        let c = pdf.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.55))
        c.press(forDuration: 0.1, thenDragTo: pdf.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.42)))
        shot(app, "3a-ink")
        let files = server.wait(30, { self.server.tree("ink/book/") }) { t in
            t.contains { $0.hasSuffix(".pkdrawing") } && t.contains { $0.hasSuffix(".ink.png") } && t.contains { $0.hasSuffix(".ink.json") }
        } ?? []
        attach("3-ink-files", files.joined(separator: "\n"))
        let drawing = try XCTUnwrap(files.first { $0.hasSuffix(".pkdrawing") }, "ink uploaded: \(files)")
        let base = String(drawing.dropLast(".pkdrawing".count))
        XCTAssertTrue(files.contains(base + ".ink.png"))
        XCTAssertTrue(files.contains(base + ".ink.json"))
        let meta = try XCTUnwrap(server.file(base + ".ink.json").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        XCTAssertEqual(meta["w"] as? Double, 612)
        XCTAssertEqual(meta["h"] as? Double, 792)
        XCTAssertEqual(meta["scale"] as? Double, 3)
        let png = try XCTUnwrap(server.file(base + ".ink.png"))
        XCTAssertEqual(Array(png.prefix(4)), [0x89, 0x50, 0x4E, 0x47])
        let pngAttach = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        pngAttach.name = "3b-uploaded-ink.png"
        pngAttach.lifetime = .keepAlways
        add(pngAttach)
        let s = waitStatus { ($0["pending"] as? Int) == 0 }
        XCTAssertEqual(s["pending"] as? Int, 0, "outbox drained")

        // relaunch: the ink is still there (local files) and nothing is re-sent
        app.terminate()
        launch(anyInput: true)
        openSource("book")
        XCTAssertEqual(status["pending"] as? Int, 0)
        shot(app, "3c-after-relaunch")
    }

    // MARK: 4. client tools routed to the iPad over the WebSocket

    func test4_ClientToolsFromTheServer() throws {
        launch()
        openSource("book")
        _ = waitStatus { ($0["connected"] as? Bool) == true }
        try server.connect()

        var r = try server.tool("navigate", ["source": "book", "page": 9, "quote": "Only the prefix tells which one is meant"])
        attach("4-navigate", "\(r)")
        XCTAssertEqual(r["ok"] as? Bool, true, "\(r)")
        XCTAssertEqual((r["result"] as? [String: Any])?["found"] as? Bool, true)
        var s = waitStatus { ($0["page"] as? Int) == 9 }
        XCTAssertGreaterThanOrEqual(s["backDepth"] as? Int ?? 0, 1)
        XCTAssertTrue(app.buttons["backPill"].waitForExistence(timeout: 5))
        shot(app, "4a-navigate")
        app.buttons["backPill"].tap()
        s = waitStatus { ($0["page"] as? Int) != 9 }
        XCTAssertNotEqual(s["page"] as? Int, 9, "back pill returns to where the jump started")

        r = try server.tool("highlight", ["source": "book", "quote": "Spaced repetition beats massed practice", "page": 7, "color": "blue"])
        attach("4-highlight", "\(r)")
        let annID = try XCTUnwrap((r["result"] as? [String: Any])?["annotation_id"] as? String, "\(r)")
        let recs = server.wait(15, { self.server.records("annotations/book.jsonl") }) { $0.contains { $0["id"] as? String == annID } } ?? []
        let rec = try XCTUnwrap(recs.first { $0["id"] as? String == annID })
        XCTAssertEqual(rec["kind"] as? String, "ai")
        XCTAssertEqual((rec["anchor"] as? [String: Any])?["page"] as? Int, 7)
        shot(app, "4b-ai-highlight")

        r = try server.tool("navigate", ["source": "book", "page": 3])
        r = try server.tool("annotate", ["source": "book", "items": [
            ["kind": "arrow", "from": ["page": 3, "quote": "every successful recall makes"],
             "to": ["page": 3, "quote": "even after a long pause"], "label": "why it works"],
            ["kind": "brace", "span": ["page": 3, "quote": "Retrieval practice works because"], "label": "claim"],
            ["kind": "underline", "span": ["page": 3, "quote": "a little easier to find the next time"]],
            ["kind": "margin_note", "at": ["page": 3, "quote": "between two study sessions"], "text": "Spacing again, see p. 7"],
            ["kind": "underline", "span": ["page": 3, "quote": "this sentence is not in the book at all"]],
        ]])
        attach("4-annotate", "\(r)")
        let res = try XCTUnwrap(r["result"] as? [String: Any], "\(r)")
        XCTAssertEqual((res["missing"] as? [Any])?.count, 1)
        XCTAssertEqual(res["drawn"] as? Int, 4)
        s = waitStatus { ($0["aiMarks"] as? Int ?? 0) > 0 }
        Thread.sleep(forTimeInterval: 1)
        shot(app, "4c-annotate")

        r = try server.tool("get_view_state", [:])
        let vs = try XCTUnwrap(r["result"] as? [String: Any])
        XCTAssertEqual(vs["source"] as? String, "book")
        XCTAssertEqual(vs["page"] as? Int, 3)
        XCTAssertNotNil(vs["visible_pages"] as? [Int])
        let visible = try XCTUnwrap(vs["visible"] as? [[String: Any]], "\(vs)")
        let p3 = try XCTUnwrap(visible.first { $0["page"] as? Int == 3 }, "\(visible)")
        XCTAssertLessThan(p3["top"] as? Double ?? 1, p3["bottom"] as? Double ?? 0)

        r = try server.tool("clear_annotations", ["source": "book"])
        XCTAssertEqual((r["result"] as? [String: Any])?["ok"] as? Bool, true)
        s = waitStatus { ($0["aiMarks"] as? Int) == 0 }
        XCTAssertEqual(s["aiMarks"] as? Int, 0)

        // a tool for the other book opens it in the reader
        r = try server.tool("navigate", ["source": "sample", "page": 2])
        XCTAssertEqual(r["ok"] as? Bool, true, "\(r)")
        s = waitStatus { ($0["source"] as? String) == "sample" }
        XCTAssertEqual(s["source"] as? String, "sample")
        _ = try server.tool("navigate", ["source": "book", "page": 1])

    }

    // MARK: 5. web panels and the bridge (chat panel = the test double)

    func test5_WebPanelsAndBridge() throws {
        launch()
        openSource("book")
        app.buttons["chatButton"].tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 15))
        let connected = web.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'ws: connected'")).firstMatch
        XCTAssertTrue(connected.waitForExistence(timeout: 20), "the panel's WebSocket authenticated with the lh_session cookie")
        XCTAssertTrue(web.staticTexts.matching(NSPredicate(format: "label CONTAINS 'ipad-ci'")).firstMatch.exists, "window.lhHost injected")
        shot(app, "5a-chat-panel")

        // a client tool sent to the panel's connection is forwarded over the bridge to the native reader
        try server.connect()
        let panel = try XCTUnwrap(try server.devices().first { ($0["kind"] as? String) == "ipad-panel" }, "panel connected")
        let r = try server.tool("navigate", ["source": "book", "page": 4], to: panel["connection"] as! String)
        XCTAssertEqual(r["ok"] as? Bool, true, "\(r)")
        var s = waitStatus { ($0["page"] as? Int) == 4 }
        XCTAssertEqual((s["lastTool"] as? [String: Any])?["from"] as? String, "chat")

        // walkthrough control over the reader
        web.buttons["Start walkthrough"].tap()
        let label = app.staticTexts["walkthroughLabel"]
        XCTAssertTrue(label.waitForExistence(timeout: 10))
        XCTAssertTrue((label.label).hasPrefix("Step 1 of 3"), label.label)
        shot(app, "5b-walkthrough")
        app.buttons["walkthroughNext"].tap()
        XCTAssertTrue(app.staticTexts["Step 2 of 3 · Recall"].waitForExistence(timeout: 5))
        app.buttons["walkthroughExit"].tap()
        s = waitStatus { ($0["walkthrough"] as? String) == "" }
        XCTAssertEqual(s["walkthrough"] as? String, "")

        // Ask tutor sends the selection to the chat panel
        debug("select 7 Spaced repetition beats massed practice")
        _ = waitStatus { !(($0["selection"] as? String) ?? "").isEmpty }
        let ask = [app.menuItems["Ask tutor"], app.buttons["Ask tutor"]].first { $0.waitForExistence(timeout: 3) }
        if let ask { ask.tap() } else { debug("asktutor") }
        attach("5-ask-path", ask == nil ? "debug command" : "menu")
        let card = web.staticTexts.matching(NSPredicate(format: "label CONTAINS 'ask_tutor: Spaced repetition'")).firstMatch
        let delivered = card.waitForExistence(timeout: 10)
        attach("5-after-ask-status", jsonText(status))
        attach("5-web-tree", web.debugDescription)
        XCTAssertTrue(delivered, "ask_tutor reached the panel")
        shot(app, "5c-ask-tutor")

        // lh:// links open in the other pane
        web.buttons["Open book page 7"].tap()
        s = waitStatus { ($0["page"] as? Int) == 7 }
        XCTAssertEqual(s["page"] as? Int, 7)
        web.links["Open stub note"].tap()
        s = waitStatus { (($0["panes"] as? [String]) ?? []).contains("web:/p/ci/notes/stub-note.md") }
        XCTAssertTrue(((s["panes"] as? [String]) ?? []).contains("web:/p/ci/notes/stub-note.md"), "\(s)")
        shot(app, "5d-note-pane")
        app.buttons["paneClose-secondary"].tap()
        app.buttons["chatButton"].tap()
    }

    // MARK: 6. split panes, new note, bookmarks

    func test6_SplitPanesNoteAndBookmark() throws {
        launch()
        openSource("book")
        app.buttons["splitButton"].tap()
        var s = waitStatus { ($0["split"] as? Bool) == true }
        XCTAssertEqual((s["panes"] as? [String])?.last, "reader:sample")
        XCTAssertTrue(app.buttons["panePicker-secondary"].waitForExistence(timeout: 5))
        shot(app, "6a-two-readers")
        app.buttons["paneSwap-primary"].tap()
        s = waitStatus { ($0["swapped"] as? Bool) == true }
        XCTAssertEqual(s["swapped"] as? Bool, true)
        shot(app, "6b-swapped")
        // the pane picker lists the project's sources
        app.buttons["panePicker-secondary"].tap()
        XCTAssertTrue(app.buttons["Study habits"].waitForExistence(timeout: 5) || app.staticTexts["Study habits"].exists)
        shot(app, "6c-pane-picker")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.95)).tap()
        app.buttons["paneClose-secondary"].tap()
        s = waitStatus { ($0["split"] as? Bool) == false }

        // the layout is remembered per project
        app.buttons["splitButton"].tap()
        _ = waitStatus { ($0["split"] as? Bool) == true }
        app.terminate()
        launch(keepLayout: true)
        openSource("book")
        s = waitStatus { ($0["split"] as? Bool) == true }
        XCTAssertEqual(s["split"] as? Bool, true, "layout restored")
        app.buttons["paneClose-secondary"].tap()

        // New note from a selection: a note file pinned to the passage, opened in the other pane
        debug("goto 5")
        debug("select 5 slow down there")
        _ = waitStatus { !(($0["selection"] as? String) ?? "").isEmpty }
        let item = [app.menuItems["New note"], app.buttons["New note"]].first { $0.waitForExistence(timeout: 3) }
        if let item { item.tap() } else { debug("newnote") }
        s = waitStatus { (($0["lastBridge"] as? String) ?? "").hasPrefix("new_note:") }
        let path = String(((s["lastBridge"] as? String) ?? "").dropFirst("new_note:".count))
        XCTAssertTrue(path.hasPrefix("notes/slow-down-there"), path)
        let note = try XCTUnwrap(server.wait(15, { self.server.file(path) }).flatMap { String(data: $0, encoding: .utf8) })
        attach("6-note", note)
        XCTAssertTrue(note.hasPrefix("---\ntitle: "))
        XCTAssertTrue(note.contains("\"quote\":\"slow down there\""))
        XCTAssertTrue(note.contains("lh://source/book?page=5"))
        XCTAssertTrue(((s["panes"] as? [String]) ?? []).contains { $0.hasPrefix("web:/p/ci/notes/slow-down-there") }, "\(s)")
        shot(app, "6d-new-note")
        let recs = server.wait(15, { self.server.records("annotations/book.jsonl") }) { $0.contains { $0["note"] as? String == path } } ?? []
        XCTAssertTrue(recs.contains { $0["note"] as? String == path }, "the passage links to the note")
        app.buttons["paneClose-secondary"].tap()

        // bookmarks/<source>.json
        app.buttons["bookmarkButton"].tap()
        let bm = server.wait(15, { self.server.file("bookmarks/book.json").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }) {
            (($0["pages"] as? [Int]) ?? []).contains(5)
        }
        XCTAssertEqual(bm?["v"] as? Int, 1)
        XCTAssertTrue(((bm?["pages"] as? [Int]) ?? []).contains(5), "\(String(describing: bm))")

        // select vs draw toggle
        app.buttons["modeToggle"].tap()
        XCTAssertEqual(app.buttons["modeToggle"].value as? String, "select")
        app.buttons["modeToggle"].tap()
        XCTAssertEqual(app.buttons["modeToggle"].value as? String, "draw")
    }
}
