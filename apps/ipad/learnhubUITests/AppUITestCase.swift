import XCTest

/// Shared steps of the app UI tests against the CI test server (apps/server on localhost:8000, seeded with
/// project `ci`, sources `book` and `sample`, and the web panel test double testserver/webstub).
class AppUITestCase: XCTestCase {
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
}
