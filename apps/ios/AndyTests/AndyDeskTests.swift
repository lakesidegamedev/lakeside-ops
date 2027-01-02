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
     "finished":[],"since":"2027-01-01T01:00:00Z","later":["msg_1:0"],"night":{"on":true,"working":false,"away":30},"ultra":{"on":true}}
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
        XCTAssertEqual(desk.ultra, true)
        XCTAssertEqual(AndyDesk(night: false, ultra: true).words.quiet, " · ultra on")
        XCTAssertEqual(AndyDesk(night: false).words.loud, "Nothing needs you")
        XCTAssertFalse(AndyDesk(night: false).isEmpty)
        XCTAssertTrue(AndyDesk().isEmpty)
        XCTAssertEqual(AndyDesk().words.loud, "")
    }

    func testWithUltraOnEverythingLiesReadyAndNothingAsks() throws {
        let desk = AndyDesk(try JSONValue.parse("""
        {"needs":[],"ready":[{"kind":"question","id":"thr_1","threadId":"thr_1","title":"Vote page","text":"Ship it?","options":["Yes","No"],"asked":"msg_7","at":"2027-01-01T04:00:00Z","plain":true}],
         "working":[{"threadId":"thr_4","title":"Runoffs","line":"Old words","waits":"Waiting for the next release","since":"2027-01-01T04:00:00Z","nextAt":"2027-01-01T05:00:00Z","state":"resting"}],
         "finished":[],"over":[{"threadId":"thr_5","title":"Maps","line":"Live","state":"done","at":"2027-01-01T03:00:00Z","new":false}],"ultra":{"on":true},"night":{"on":false}}
        """))
        XCTAssertEqual(desk.needs, [])
        XCTAssertEqual(desk.ready.map(\.plain), [true])
        XCTAssertNotNil(desk.ready.first?.at)
        XCTAssertEqual(desk.words.loud, "1 waiting on results")
        XCTAssertEqual(desk.words.quiet, " · 1 done · 1 ready")
        XCTAssertEqual(desk.finished.map(\.threadID), ["thr_5"])
        XCTAssertTrue(desk.working[0].rests.hasPrefix("Waiting for the next release, next look "))
    }

    func testAMomentNamesItsDayUnlessItIsToday() throws {
        let calendar = Calendar.current
        let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2027, month: 1, day: 1, hour: 20)))
        func at(_ year: Int, _ month: Int, _ day: Int, _ hour: Int) throws -> Date { try XCTUnwrap(calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))) }
        let today = try at(2027, 1, 1, 9), before = try at(2026, 12, 31, 23), next = try at(2027, 1, 2, 1), old = try at(2026, 11, 3, 9)
        XCTAssertEqual(AndyFormat.stamp(today, now: now), AndyFormat.time(today))
        XCTAssertEqual(AndyFormat.stamp(before, now: now), "Yesterday " + AndyFormat.time(before))
        XCTAssertEqual(AndyFormat.stamp(next, now: now), "Tomorrow " + AndyFormat.time(next))
        XCTAssertTrue(AndyFormat.stamp(old, now: now).contains("2026"))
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
