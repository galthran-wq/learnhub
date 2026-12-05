import XCTest

/// The app is the web app (decision 0023): native login, then the server's web app full screen, the same interface as
/// on the PC, with the Pencil tools in the reader's bar. The session survives a relaunch; the web app's Log out (or a
/// revoked session) brings the native login back.
final class ShellTests: AppUITestCase {
    func test1_LoginWebAppToolsAndSession() throws {
        continueAfterFailure = true
        launch(reset: true)
        XCTAssertTrue(app.secureTextFields["passwordField"].waitForExistence(timeout: 15), "native login first")
        shot("shell-1a-login")
        open("/")
        // the PC home: projects
        XCTAssertTrue(web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'CI project'")).firstMatch.waitForExistence(timeout: 20), "the web app's project list")
        shot("shell-1b-home")

        // the project home and the reader, in the web app's own interface
        debug("nav /p/ci/read/book")
        waitPane("reader:")
        // no Pencil strip at launch or for fingers; the Pencil's first touch (or hover, double-tap, squeeze) brings
        // it up: the simulator has no Pencil, so `ink pencil on` stands in for the shell's sensor (device checklist)
        sleep(2)
        XCTAssertFalse(el("Undo ink").exists, "no Pencil capsules before the Pencil is used")
        shot("shell-1b2-reader-no-strip")
        ink("pencil on")
        XCTAssertTrue(el("Undo ink").waitForExistence(timeout: 10), "the Pencil capsules over the reader")
        for t in ["Pen", "Highlighter", "Eraser", "Lasso (move ink)", "Done"] {
            XCTAssertTrue(el(t).exists, "Pencil strip: \(t)")
        }
        XCTAssertTrue(el("Undo ink").exists)
        XCTAssertFalse(app.otherElements["PKPaletteView"].exists, "no PencilKit tool picker")
        // a finger tap on a tool reaches the shell
        el("Highlighter").tap()
        waitStatus(5) { ($0["tool"] as? String) == "highlighter" }
        XCTAssertEqual(status["tool"] as? String, "highlighter")
        el("Pen").tap()
        el("Pen").tap()   // the selected tool again: its options
        XCTAssertTrue(el("Size 3").waitForExistence(timeout: 5), "the pen's options float under the strip")
        shot("shell-1c-reader-pen-options")
        el("Pen").tap()
        // idle: the strip goes away again
        ink("pencil off")
        XCTAssertTrue(el("Undo ink").waitForNonExistence(timeout: 5), "the strip hides once the Pencil is idle")

        // two sides and the chat: the PC workspace
        debug("split")
        sleep(1)
        sleep(2)
        shot("shell-1d-split-chat")
        debug("split")

        // the session survives a relaunch: no login screen
        app.terminate()
        launch()
        XCTAssertFalse(app.secureTextFields["passwordField"].waitForExistence(timeout: 5), "still logged in")
        XCTAssertTrue(web.waitForExistence(timeout: 20))
        waitStatus(30) { ($0["loaded"] as? Bool) == true }

        // the web app's Log out: back to the native login
        debug("nav /")
        let logout = el("Log out")
        XCTAssertTrue(logout.waitForExistence(timeout: 20))
        logout.tap()
        XCTAssertTrue(app.secureTextFields["passwordField"].waitForExistence(timeout: 15), "native login after the web's Log out")
        loginIfNeeded()
        XCTAssertTrue(web.waitForExistence(timeout: 20))
    }

    /// The keyboard (the software keyboard here; on a device also the compact shortcut bar of a hardware keyboard or
    /// the Pencil) is reported to the web, which lifts its bottom-anchored overlays above it.
    func test2_BottomOverlaysStayAboveTheKeyboard() throws {
        continueAfterFailure = true
        launch()
        open("/p/ci/read/markers")
        waitPane("reader:")
        debug("key /")   // the reader's "/": the tutor's composer
        sleep(2)
        let k0 = ink("kb")
        let input = rect(k0["input"])
        XCTAssertFalse(input.isNull, "the composer is on screen: \(k0)")
        guard !input.isNull else { return }
        // a finger tap: WebKit shows the keyboard only for a user's tap. The state is read from the status label
        // (typing a command into the debug field would bring that field's own keyboard up)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: input.midX, dy: input.midY)).tap()
        let st = waitStatus(8) { s in self.num((s["keyboard"] as? [String: Any])?["nativeBottom"]) > 0 && ((s["keyboard"] as? [String: Any])?["focused"] as? String) == "tutor-input" }
        let k = st["keyboard"] as? [String: Any] ?? [:]
        shot("shell-2a-keyboard")
        measurements["2a-keyboard"] = k
        let bottom = num(k["nativeBottom"])
        try XCTSkipUnless(bottom > 0, "no keyboard came up in this simulator: \(k)")
        let webFrame = rect(k["webFrameWin"])
        if app.keyboards.firstMatch.exists {
            let kf = app.keyboards.firstMatch.frame
            measurements["2a-keyboardFrame"] = arr(kf)
            // the keyboard element is the keys; the frame UIKit reports also has the shortcut/predictive bar above them
            let keys = max(0, webFrame.maxY - kf.minY)
            XCTAssertGreaterThanOrEqual(bottom, keys - 2, "the strip covers at least the keys")
            XCTAssertLessThanOrEqual(bottom, keys + 90, "and no more than the keys and their bar")
        }
        XCTAssertEqual(k["kb"] as? String, "\(Int(bottom))px", "the web got the strip")
        let readout = rect(k["readout"])
        XCTAssertLessThanOrEqual(readout.maxY, webFrame.maxY - bottom + 0.5, "the zoom readout sits above the keyboard: \(k)")
        // gone again (the composer loses focus): the overlays come back down
        // a finger tap on the page (a free spot left of it): the composer loses focus
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: webFrame.minX + 40, dy: webFrame.midY - 200)).tap()
        let st2 = waitStatus(8) { s in self.num((s["keyboard"] as? [String: Any])?["nativeBottom"]) == 0 && ((s["keyboard"] as? [String: Any])?["kb"] as? String) == "0px" }
        measurements["2b-hidden"] = st2["keyboard"] ?? [:]
        XCTAssertEqual(((st2["keyboard"] as? [String: Any])?["kb"] as? String), "0px", "keyboard hidden: \(st2["keyboard"] ?? [:])")
        // the page as a whole never stays shifted (WebKit's reveal-the-field scroll) and can't be dragged: no empty
        // space below the app, no page-level scroll bar
        let k2 = st2["keyboard"] as? [String: Any] ?? [:]
        let off = k2["mainOffset"] as? [Double] ?? [-1, -1]
        XCTAssertEqual(off, [0, 0], "the page is back at the top after the keyboard: \(k2)")
        let ms = k2["mainScroll"] as? [String: Any] ?? [:]
        XCTAssertEqual(ms["enabled"] as? Bool, false, "the page itself doesn't scroll: \(ms)")
        XCTAssertEqual(ms["indicator"] as? Bool, false, "no page-level scroll bar: \(ms)")
        // a hard upward drag over the empty margin left of the page: the reader may scroll, the page itself doesn't
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: webFrame.minX + 30, dy: webFrame.maxY - 60))
        from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: webFrame.minX + 30, dy: webFrame.minY + 80)))
        sleep(2)   // any move of the page refreshes the status (UI tests), so a stale [0, 0] means it never moved
        let st3 = waitStatus(4) { _ in true }
        let off3 = (st3["keyboard"] as? [String: Any])?["mainOffset"] as? [Double] ?? [-1, -1]
        XCTAssertEqual(off3, [0, 0], "a drag doesn't move the page as a whole: \(st3["keyboard"] ?? [:])")
    }

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
