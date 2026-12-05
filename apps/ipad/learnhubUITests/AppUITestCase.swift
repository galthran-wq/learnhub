import XCTest

/// Shared steps of the app UI tests against the CI test server (apps/server on localhost:8000 serving the real web
/// app from apps/web/dist, seeded with project `ci`: sources `book`, `sample` and `markers`, note `notes/ink-align.md`).
class AppUITestCase: XCTestCase {
    let server = TestServer()
    var app: XCUIApplication!
    private var seq = 0
    var measurements: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        try server.login()
    }

    override func tearDown() {
        if !measurements.isEmpty, let data = try? JSONSerialization.data(withJSONObject: measurements, options: [.prettyPrinted, .sortedKeys]) {
            let a = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
            a.name = "\(name.split(separator: " ").last?.dropLast() ?? "test")-measurements.json"
            a.lifetime = .keepAlways
            add(a)
        }
        server.disconnect()
        super.tearDown()
    }

    func launch(reset: Bool = false, anyInput: Bool = false, extra: [String] = []) {
        app = XCUIApplication()
        app.launchArguments = ["-uiTest", "-serverURL", TestServer.base.absoluteString, "-deviceName", TestServer.device,
                               "-inkUploadDelay", "0.5", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        if reset { app.launchArguments += ["-resetState", "YES"] }
        if anyInput { app.launchArguments += ["-uiTestAnyInput", "YES"] }
        app.launchArguments += extra
        app.launch()
    }

    var status: [String: Any] {
        let el = app.staticTexts["debugStatus"]
        guard el.waitForExistence(timeout: 5), let v = (el.value as? String).flatMap({ $0.isEmpty ? nil : $0 }) ?? Optional(el.label),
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

    func debug(_ cmd: String) {
        let f = app.textFields["dbgCmd"]
        XCTAssertTrue(f.waitForExistence(timeout: 5))
        f.tap()
        // a tap during a keyboard animation sometimes leaves the field without focus (typeText then fails)
        for _ in 0..<3 where (f.value(forKey: "hasKeyboardFocus") as? Bool) != true {
            usleep(400_000)
            f.tap()
        }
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

    var web: XCUIElement { app.webViews.firstMatch }

    /// A web element by its accessibility label, whatever its role (aria-pressed buttons are toggles).
    func el(_ label: String) -> XCUIElement { web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch }

    /// Login (if needed), the web app loaded, then `path` in the web app's router.
    func open(_ path: String) {
        loginIfNeeded()
        XCTAssertTrue(web.waitForExistence(timeout: 30), "the web app is on screen")
        let s = waitStatus(30) { ($0["loaded"] as? Bool) == true }
        XCTAssertEqual(s["loaded"] as? Bool, true, "web app loaded: \(s)")
        sleep(1)
        debug("nav \(path)")
    }

    /// Waits for an ink pane whose id starts with `prefix` (`reader:`, `note:`), with `minSurfaces` layers laid out.
    @discardableResult
    func waitPane(_ prefix: String, minSurfaces: Int = 1, timeout: TimeInterval = 40) -> [String: Any] {
        let s = waitStatus(timeout) { st in
            ((st["panes"] as? [[String: Any]]) ?? []).contains { ($0["id"] as? String ?? "").hasPrefix(prefix) && (($0["surfaces"] as? Int) ?? 0) >= minSurfaces }
        }
        let pane = ((s["panes"] as? [[String: Any]]) ?? []).first { ($0["id"] as? String ?? "").hasPrefix(prefix) }
        XCTAssertNotNil(pane, "ink pane \(prefix) reported: \(s)")
        return pane ?? [:]
    }

    /// Sends `ink <seq> <command>` and returns the parsed result.
    @discardableResult
    func ink(_ command: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        seq += 1
        debug("ink \(seq) \(command)")
        let el = app.staticTexts["inkStatus"]
        let prefix = "\(seq)|"
        let end = Date().addingTimeInterval(timeout)
        var v = ""
        while Date() < end {
            v = (el.value as? String).flatMap { $0.isEmpty ? nil : $0 } ?? el.label
            if v.hasPrefix(prefix) { break }
            usleep(200_000)
        }
        guard v.hasPrefix(prefix), let o = try? JSONSerialization.jsonObject(with: Data(v.dropFirst(prefix.count).utf8)) as? [String: Any] else {
            XCTFail("no result for 'ink \(command)': \(v.prefix(200))", file: file, line: line)
            return [:]
        }
        if let e = o["error"] { XCTFail("ink \(command): \(e)", file: file, line: line) }
        usleep(300_000)   // the debug field's keyboard is gone before any screenshot
        return o
    }

    func jsonText(_ o: [String: Any]) -> String {
        (try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? "\(o)"
    }

    // MARK: geometry helpers

    func num(_ v: Any?) -> CGFloat { CGFloat((v as? NSNumber)?.doubleValue ?? .nan) }

    func rect(_ v: Any?) -> CGRect {
        guard let a = v as? [Double], a.count == 4 else { return .null }
        return CGRect(x: a[0], y: a[1], width: a[2], height: a[3])
    }

    func arr(_ r: CGRect) -> [Double] {
        r.isNull ? [] : [r.minX, r.minY, r.width, r.height].map { $0.isFinite ? (Double($0) * 100).rounded() / 100 : -1 }
    }

    func edgeDelta(_ a: CGRect, _ b: CGRect) -> CGFloat {
        guard !a.isNull, !b.isNull else { return 999 }
        return [abs(a.minX - b.minX), abs(a.minY - b.minY), abs(a.maxX - b.maxX), abs(a.maxY - b.maxY)].max()!
    }

    /// Finger drag in window points (with -uiTestAnyInput this draws).
    func drag(_ a: CGPoint, _ b: CGPoint) {
        let o = app.coordinate(withNormalizedOffset: .zero)
        o.withOffset(CGVector(dx: a.x, dy: a.y)).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: b.x, dy: b.y)),
                                                       withVelocity: XCUIGestureVelocity(rawValue: 300), thenHoldForDuration: 0.05)
    }

    func screen(_ name: String) -> XCUIScreenshot {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        return s
    }
}
