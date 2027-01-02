@testable import Andy
import LakesideCore
import XCTest

@MainActor
final class AndyDeskTests: XCTestCase {
    private let wire = """
    {"needs":[{"kind":"question","id":"thr_1","threadId":"thr_1","title":"Old money","text":"One for one?","options":["Yes","No"],"choices":[{"label":"Yes","detail":"It is converted now."},{"label":"No","detail":""}],"asked":"msg_7"},
              {"kind":"approval","id":"apr_1","threadId":"thr_2","title":"Studio","text":"Release","options":[]}],
     "working":[{"threadId":"thr_3","title":"Bank lending","line":"Testing it","done":3,"total":5,"startedAt":"2027-01-01T04:00:00Z","state":"working"},
                {"threadId":"thr_4","title":"Runoffs","line":"In line","done":0,"total":0,"startedAt":null,"state":"resting"}],
     "finished":[],"since":"2027-01-01T01:00:00Z","later":["msg_1:0"],"night":{"on":true,"working":false,"away":30}}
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
        XCTAssertEqual(desk.words.quiet, " · 1 working · night shift on")
        XCTAssertEqual(desk.needs.first?.means, ["Yes": "It is converted now."])
        XCTAssertEqual(desk.needs.map(\.yesNo), [true, false])
        XCTAssertEqual(desk.needs.map(\.asked), ["msg_7", ""])
        XCTAssertEqual(desk.night, true)
        XCTAssertEqual(AndyDesk(night: false).words.loud, "Nothing needs you")
        XCTAssertFalse(AndyDesk(night: false).isEmpty)
        XCTAssertTrue(AndyDesk().isEmpty)
        XCTAssertEqual(AndyDesk().words.loud, "")
    }

    func testAQuestionSaysWhatEachAnswerMeans() throws {
        let blocks = AndyBlockParser.parse("Ready.\n\n```ask\n{\"question\":\"Merge it?\",\"options\":[\"Yes\",\"No\"],\"details\":[\"It goes in.\"]}\n```")
        guard case .choice(let choice)? = blocks.last else { return XCTFail("not a question") }
        XCTAssertEqual(choice.items.first?.options.map(\.detail), ["It goes in.", ""])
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
