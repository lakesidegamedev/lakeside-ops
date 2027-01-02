@testable import Andy
import LakesideCore
import XCTest

final class AndyReportTests: XCTestCase {
    func testLinksReadAsWords() {
        XCTAssertEqual(AndyThreadReport.plain("I published [the fix](https://example.com/1) today."), "I published the fix today.")
        XCTAssertEqual(AndyThreadReport.plain("See [the fix](https://exam"), "See the fix")
        XCTAssertEqual(AndyThreadReport.plain("Array [1] stays"), "Array [1] stays")
    }

    func testAQuestionInTheMainChatKnowsWhoAsked() {
        let report = "```report\n{\"thread\":\"thr_1\",\"title\":\"Fix\",\"state\":\"waiting\",\"line\":\"Needs you\"}\n```"
        let ask = "\n\n```ask\n{\"question\":\"Ship it?\",\"options\":[\"Yes\",\"No\"]}\n```"
        XCTAssertEqual(AndyThreadReport.asker(report + ask), "thr_1")
        XCTAssertNil(AndyThreadReport.asker(report))
        XCTAssertNil(AndyThreadReport.asker("Words" + ask))
    }

    func testANoteUnderAQuestionLeavesItOpen() {
        func said(_ id: String, _ role: AndyMessageRole, _ text: String) -> AndyMessage { AndyMessage(id: id, role: role, text: text, at: Date(), status: .final) }
        let asked = said("ask", .andy, "Five ideas.\n\n```ask\n{\"question\":\"Which?\",\"options\":[\"One\",\"Two\"]}\n```")
        let note = said("note", .andy, "```report\n{\"thread\":\"thr_1\",\"title\":\"Fix\",\"state\":\"done\",\"line\":\"Done.\"}\n```")
        XCTAssertEqual(AndyThreadReport.open(in: [asked, note]), "ask")
        XCTAssertNil(AndyThreadReport.reply(to: 0, in: [asked, note]))
        let answered = [asked, note, said("owner", .owner, "One")]
        XCTAssertNil(AndyThreadReport.open(in: answered))
        XCTAssertEqual(AndyThreadReport.reply(to: 0, in: answered), "One")
        XCTAssertEqual(AndyThreadReport.open(in: [asked, note, said("newer", .andy, asked.text)]), "newer")
        XCTAssertNil(AndyThreadReport.open(in: [note]))
    }

    func testOnlyOpenWorkCountsAsWatched() {
        XCTAssertEqual(AndyWatchGroup.title(open: 3, finished: 16), "Watching 3 jobs · 16 finished")
        XCTAssertEqual(AndyWatchGroup.title(open: 1, finished: 0), "Watching 1 job")
        XCTAssertEqual(AndyWatchGroup.title(open: 0, finished: 2), "2 finished jobs")
    }

    func testAQuestionIsNotAnApproval() throws {
        func read(_ choices: String) throws -> AndyApproval {
            try XCTUnwrap(AndyWire.approval(JSONValue.parse(#"{"id":"a","runId":"r","threadId":"t","title":"Ticket #85: May a parent list it?","status":"pending","choices":\#(choices)}"#)))
        }
        let question = try read(#"[{"id":"o0","label":"Allow it","style":"neutral"},{"id":"o1","label":"Leave it","style":"destructive"}]"#)
        XCTAssertEqual(question.smart.kindLabel, "Question")
        XCTAssertFalse(try read(#"[{"id":"approve","label":"Approve","style":"primary"},{"id":"reject","label":"Reject","style":"destructive"}]"#).question)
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
