@testable import Andy
import LakesideCore
import XCTest

final class AndyReportTests: XCTestCase {
    func testLinksReadAsWords() {
        XCTAssertEqual(AndyThreadReport.plain("I published [the fix](https://example.com/1) today."), "I published the fix today.")
        XCTAssertEqual(AndyThreadReport.plain("See [the fix](https://exam"), "See the fix")
        XCTAssertEqual(AndyThreadReport.plain("Array [1] stays"), "Array [1] stays")
    }

    func testAReportThatWasPutAwayLeavesNoGap() {
        let text = "```report\n{\"thread\":\"thr_1\",\"title\":\"Fix\",\"state\":\"done\",\"line\":\"Done.\"}\n```"
        XCTAssertEqual(AndyThreadReport.alone(in: text)?.thread, "thr_1")
        XCTAssertNil(AndyThreadReport.alone(in: "Words first\n" + text))
        let messages = [
            AndyMessage(id: "one", role: .andy, text: text, at: Date(), status: .final),
            AndyMessage(id: "two", role: .andy, text: "Hello", at: Date(), status: .final),
        ]
        XCTAssertEqual(AndyTranscript.shown(messages) { $0.id == "one" }.map(\.id), ["two"])
    }
}
