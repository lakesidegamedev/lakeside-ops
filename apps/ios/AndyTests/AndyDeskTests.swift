@testable import Andy
import LakesideCore
import XCTest

@MainActor
final class AndyDeskTests: XCTestCase {
    private let wire = """
    {"needs":[{"kind":"question","id":"thr_1","threadId":"thr_1","title":"Old money","text":"One for one?","options":["Yes","No"]},
              {"kind":"approval","id":"apr_1","threadId":"thr_2","title":"Studio","text":"Release","options":[]}],
     "working":[{"threadId":"thr_3","title":"Bank lending","line":"Testing it","done":3,"total":5,"startedAt":"2027-01-01T04:00:00Z","state":"working"},
                {"threadId":"thr_4","title":"Runoffs","line":"In line","done":0,"total":0,"startedAt":null,"state":"resting"}],
     "finished":[],"since":"2027-01-01T01:00:00Z","later":["msg_1:0"]}
    """

    func testTheDeskIsReadAndSaidInOneLine() throws {
        let desk = AndyDesk(try JSONValue.parse(wire))
        XCTAssertEqual(desk.needs.map(\.approval), [false, true])
        XCTAssertEqual(desk.needs.first?.options, ["Yes", "No"])
        XCTAssertEqual(desk.working.first?.done, 3)
        XCTAssertNotNil(desk.working.first?.startedAt)
        XCTAssertNil(desk.working.last?.startedAt)
        XCTAssertEqual(desk.later, ["msg_1:0"])
        XCTAssertEqual(desk.words.loud, "2 need you")
        XCTAssertEqual(desk.words.quiet, " · 2 working")
        XCTAssertTrue(AndyDesk().isEmpty)
        XCTAssertEqual(AndyDesk().words.loud, "")
    }

    func testOffersSideBySideAreOneList() {
        func card(_ title: String, _ more: String = "") -> String { "```thread\n{\"title\":\"\(title)\",\"goal\":\"Do it.\"\(more)}\n```" }
        let blocks = AndyBlockParser.parse("Three parts.\n\n" + card("One", ",\"start\":true,\"why\":\"Loans fell.\"") + "\n\n" + card("Two") + "\n\nAnd one idea.\n\n" + card("Three"))
        let parts = AndyPart.grouped(blocks, splits: true)
        XCTAssertEqual(parts.map(\.offers.count), [0, 2, 0, 1])
        XCTAssertEqual(parts[1].offers.map(\.index), [0, 1])
        XCTAssertEqual(parts[1].offers.map(\.start), [true, false])
        XCTAssertEqual(parts[1].offers.first?.why, "Loans fell.")
        XCTAssertTrue(AndyPart.grouped(blocks, splits: false).allSatisfy(\.offers.isEmpty))
    }
}
