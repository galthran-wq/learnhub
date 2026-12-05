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
        for t in ["Pen", "Highlighter", "Eraser", "Lasso (move ink)"] {
            XCTAssertTrue(web.buttons[t].exists, "Pencil tool \(t) in the bar")
        }
        XCTAssertTrue(web.buttons["Undo ink"].exists)
        XCTAssertFalse(app.otherElements["PKPaletteView"].exists, "no PencilKit tool picker")
        // a finger tap on a tool reaches the shell
        web.buttons["Highlighter"].tap()
        waitStatus(5) { ($0["tool"] as? String) == "highlighter" }
        XCTAssertEqual(status["tool"] as? String, "highlighter")
        web.buttons["Pen"].tap()
        web.buttons["Pen"].tap()   // the selected tool again: its options
        XCTAssertTrue(web.buttons["Size 3"].waitForExistence(timeout: 5), "the pen's options float under the bar")
        shot("shell-1c-reader-pen-options")
        web.buttons["Pen"].tap()

        // two panes and the chat: the PC workspace
        web.buttons["Split"].tap()
        XCTAssertTrue(web.buttons["Close pane"].firstMatch.waitForExistence(timeout: 10))
        web.buttons["Tutor"].firstMatch.tap()
        sleep(2)
        shot("shell-1d-split-chat")
        web.buttons["Close pane"].firstMatch.tap()

        // the session survives a relaunch: no login screen
        app.terminate()
        launch()
        XCTAssertFalse(app.secureTextFields["passwordField"].waitForExistence(timeout: 5), "still logged in")
        XCTAssertTrue(web.waitForExistence(timeout: 20))
        waitStatus(30) { ($0["loaded"] as? Bool) == true }

        // the web app's Log out: back to the native login
        debug("nav /")
        let logout = web.buttons["Log out"]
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
