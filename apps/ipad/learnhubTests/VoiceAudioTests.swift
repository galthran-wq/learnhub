import AVFoundation
import XCTest
@testable import learnhub

/// S9 voice: parsing of the `voice_audio_session` bridge payload and the media-capture origin check. No audio
/// session is activated here (the simulator has no audio hardware to rely on).
final class VoiceAudioTests: XCTestCase {
    func testParsesActive() throws {
        XCTAssertTrue(try VoiceAudio.parseActive(["active": true]))
        XCTAssertFalse(try VoiceAudio.parseActive(["active": false]))
        // as WebKit delivers JS booleans
        XCTAssertTrue(try VoiceAudio.parseActive(["active": NSNumber(value: true)]))
        XCTAssertFalse(try VoiceAudio.parseActive(["active": NSNumber(value: false)]))
    }

    func testRejectsMissingOrNonBooleanActive() {
        for payload: [String: Any] in [[:], ["active": 1], ["active": "true"], ["active": NSNull()], ["on": true]] {
            XCTAssertThrowsError(try VoiceAudio.parseActive(payload), "\(payload)") { error in
                XCTAssertEqual((error as? BridgeFailure)?.code, "bad_request")
            }
        }
    }

    func testRouteChangeReasonNames() {
        XCTAssertEqual(VoiceAudio.reasonName(AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue), "old_device_unavailable")
        XCTAssertEqual(VoiceAudio.reasonName(9999), "unknown")
    }

    func testMicrophoneOnlyForTheServerOrigin() throws {
        let base = try XCTUnwrap(URL(string: "https://learnhub.example.org"))
        XCTAssertTrue(ShellViewController.isServerOrigin(scheme: "https", host: "learnhub.example.org", port: 0, base: base))
        XCTAssertTrue(ShellViewController.isServerOrigin(scheme: "https", host: "LearnHub.example.org", port: 443, base: base))
        XCTAssertFalse(ShellViewController.isServerOrigin(scheme: "http", host: "learnhub.example.org", port: 0, base: base))
        XCTAssertFalse(ShellViewController.isServerOrigin(scheme: "https", host: "evil.example.org", port: 0, base: base))
        XCTAssertFalse(ShellViewController.isServerOrigin(scheme: "https", host: "learnhub.example.org", port: 8443, base: base))
        let local = try XCTUnwrap(URL(string: "http://localhost:8765/"))
        XCTAssertTrue(ShellViewController.isServerOrigin(scheme: "http", host: "localhost", port: 8765, base: local))
        XCTAssertFalse(ShellViewController.isServerOrigin(scheme: "http", host: "localhost", port: 0, base: local))
    }
}
