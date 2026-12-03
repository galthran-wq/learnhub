import XCTest

final class PDFReaderUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testLaunchShowsPDFAndScrolls() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-doc", "sample"]
        app.launch()

        let pdf = app.descendants(matching: .any)["pdfView"]
        XCTAssertTrue(pdf.waitForExistence(timeout: 20), "PDFView not found")
        XCTAssertEqual(pdf.value as? String, "pages:6", "bundled PDF did not load")

        // Give PDFKit a moment to rasterise tiles before the first screenshot.
        sleep(2)
        attachScreenshot(app, name: "01-launch")

        pdf.swipeUp(velocity: .slow)
        sleep(2)
        attachScreenshot(app, name: "02-after-scroll-1")

        pdf.swipeUp(velocity: .fast)
        pdf.swipeUp(velocity: .fast)
        sleep(2)
        attachScreenshot(app, name: "03-after-scroll-2")
    }

    @MainActor
    private func attachScreenshot(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
