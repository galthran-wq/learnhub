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
        XCTAssertTrue(web.buttons["Zoom in"].waitForExistence(timeout: 10), "the reader's toolbar")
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

        // two sides and the chat: the PC workspace
        debug("split")
        XCTAssertTrue(el("Close split").waitForExistence(timeout: 10))
        if el("Tutor").exists { el("Tutor").tap() }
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

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
