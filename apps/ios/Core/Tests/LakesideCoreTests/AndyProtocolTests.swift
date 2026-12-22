import XCTest
@testable import LakesideCore

final class AndyProtocolTests: XCTestCase {
    func testRoutesRejectValuesThatCouldEscapeAPath() {
        XCTAssertEqual(AndyAPI.threadPath("thr_01"), "/app/v1/threads/thr_01")
        XCTAssertEqual(AndyAPI.messagesPath("thr_01"), "/app/v1/threads/thr_01/messages")
        XCTAssertEqual(AndyAPI.runEventsPath("run_02"), "/app/v1/runs/run_02/events")
        XCTAssertEqual(AndyAPI.approvalResponsePath("apr_03"), "/app/v1/approvals/apr_03/respond")
        XCTAssertNil(AndyAPI.threadPath("../../admin"))
        XCTAssertNil(AndyAPI.threadPath("thr/01"))
        XCTAssertNil(AndyAPI.runPath(""))
    }

    func testEventDecoderKeepsKnownAndUnknownPayloadFields() throws {
        let event = try XCTUnwrap(AndyEventDecoder.decode(
            name: "message.delta",
            data: #"{"runId":"run_01","messageId":"msg_03","delta":"Website live.","future":true}"#
        ))
        XCTAssertEqual(event.name, "message.delta")
        XCTAssertEqual(event.payload["runId"].string, "run_01")
        XCTAssertEqual(event.payload["delta"].string, "Website live.")
        XCTAssertTrue(event.payload["future"].bool)
    }

    func testEventDecoderRejectsNonObjectFrames() {
        XCTAssertNil(AndyEventDecoder.decode(name: "message.delta", data: "not json"))
        XCTAssertNil(AndyEventDecoder.decode(name: "message.delta", data: #""text""#))
        XCTAssertNil(AndyEventDecoder.decode(name: "message.delta", data: "{}"))
    }
}
