import XCTest

/// Spec 11 §Reconnecting: the app goes to the background (WKWebView suspends the page, its WebSocket may die) and comes
/// back. On `didBecomeActive` the shell tells the web app (`app_active`), which checks its socket and reconnects, so
/// client tools reach the reader again and a running tutor turn resyncs.
final class ReconnectTests: AppUITestCase {
    func test1_BackFromTheBackgroundTheReaderAnswersToolsAgain() throws {
        continueAfterFailure = true
        launch(reset: true)
        open("/p/ci/read/book")
        waitPane("reader:")
        try server.connect()
        let ok: ([String: Any]) -> Bool = { ($0["ok"] as? Bool) == true }
        let first = server.wait(20, { try? self.server.tool("get_view_state", [:]) }, until: ok)
        XCTAssertEqual(first?["ok"] as? Bool, true, "the web app answers client tools: \(String(describing: first))")

        XCUIDevice.shared.press(.home)
        sleep(25)   // long enough for WebKit to suspend the page
        app.activate()
        XCTAssertTrue(web.waitForExistence(timeout: 20))
        let back = server.wait(30, { try? self.server.tool("get_view_state", [:], to: TestServer.device) }, until: ok)
        XCTAssertEqual(back?["ok"] as? Bool, true, "client tools reach the web app again: \(String(describing: back))")
        let devices = (try? server.devices()) ?? []
        XCTAssertTrue(devices.contains { ($0["device"] as? String) == TestServer.device && ($0["kind"] as? String) == "ipad-web" },
                      "the web app is connected again: \(devices)")
        shot(app, "reconnect-1-back-from-background")
    }
}
