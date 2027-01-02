import XCTest
import LakesideCore
@testable import Andy

final class AndyJobTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func run(_ id: String, _ status: AndyRunStatus, for seconds: TimeInterval) -> AndyRun {
        AndyRun(
            id: id, threadID: "thr_" + id, threadTitle: "Harbor", status: status, title: "Harbor",
            startedAt: now.addingTimeInterval(-seconds), updatedAt: now,
            progress: [AndyProgressStep(id: "step", label: "Reading source files", state: .running, at: now)]
        )
    }

    private func cards(_ runs: [AndyRun], showing: Set<String> = [], leaving: Bool = false, reply: String? = nil) -> [AndyJobCard] {
        AndyJobPlan.cards(runs: runs, showing: showing, now: now, leavingApp: leaving, title: { $0.title }, reply: { _ in reply })
    }

    func testAQuickAnswerNeverReachesTheLockScreen() {
        XCTAssertTrue(cards([run("a", .running, for: 3)]).isEmpty)
        XCTAssertEqual(cards([run("a", .running, for: 3)], leaving: true).map(\.runID), ["a"])
        XCTAssertTrue(cards([run("a", .running, for: 1)], leaving: true).isEmpty)
        XCTAssertEqual(cards([run("a", .running, for: 8)]).first?.state.phase, .working)
        XCTAssertTrue(cards([run("a", .done, for: 60)]).isEmpty)
        XCTAssertTrue(cards([run("run_pending_a", .queued, for: 60)]).isEmpty)
    }

    func testAJobThatWasPickedUpAgainIsNotCalledFailed() {
        let card = cards([run("a", .failed, for: 60)], showing: ["a"])[0]
        var next = AndyRun(id: "b", threadID: "thr_a", threadTitle: "Harbor", status: .running, title: "Harbor", startedAt: now, updatedAt: now, progress: [])
        XCTAssertTrue(AndyJobPlan.goesOn(card, runs: [next]))
        next.threadID = "thr_b"
        XCTAssertFalse(AndyJobPlan.goesOn(card, runs: [next]))
    }

    func testOnlyTwoAtOnceAndAQuestionGoesFirst() {
        let many = [run("a", .running, for: 90), run("b", .running, for: 20), run("c", .waiting, for: 300)]
        XCTAssertEqual(cards(many).map(\.runID), ["c", "b"])
        XCTAssertEqual(cards(many, showing: ["a"]).map(\.runID), ["a", "c"])
    }

    func testACardTurnsIntoDoneOrAQuestion() {
        let done = cards([run("a", .done, for: 60)], showing: ["a"], reply: "The harbor is **open** again.\n\nMore below.").first
        XCTAssertEqual(done?.state.phase, .done)
        XCTAssertEqual(done?.state.line, "The harbor is open again.")
        XCTAssertEqual(done?.over, true)
        let asks = "I found two ways.\n\n```ask\n{\"question\":\"Which one?\",\"options\":[\"First\",\"Second\"]}\n```"
        let question = cards([run("a", .done, for: 60)], showing: ["a"], reply: asks).first
        XCTAssertEqual(question?.state.phase, .waiting)
        XCTAssertEqual(question?.state.line, "Which one?")
        XCTAssertEqual(cards([run("a", .cancelled, for: 60)], showing: ["a"]).first?.state.phase, .stopped)
        XCTAssertEqual(cards([run("a", .failed, for: 60)], showing: ["a"]).first?.state.phase, .failed)
    }

    func testLongLinesAreCutAtAWord() {
        XCTAssertEqual(AndyJobPlan.short("one  two\nthree", 40), "one two three")
        XCTAssertEqual(AndyJobPlan.short("one two three", 9), "one two…")
    }

    func testASharedReplyIsPlainText() {
        let reply = """
        ## Harbor

        The **harbor** is open.

        - First
        - Second

        | Place | Ships |
        | --- | --- |
        | North | 4 |

        ```stats
        [{"label":"Ships","value":"12","change":"+2"}]
        ```

        ```next
        ["Tell me more"]
        ```
        """
        let text = AndyShareText.clean(reply)
        XCTAssertEqual(text, "Harbor\n\nThe harbor is open.\n\n• First\n• Second\n\nNorth: Ships 4\n\nShips: 12 (+2)")
        XCTAssertEqual(AndyShareText.clean("![A photo](https://andy.example/photo?token=abc)"), "")
        let (kept, cut) = AndyShareText.fitting(AndyShareText.blocks("One line.\n\nAnother line."), limit: 12)
        XCTAssertEqual(kept.count, 1)
        XCTAssertTrue(cut)
    }

    func testLiveActivityTracksKindAndOtherActiveJobs() {
        let first = AndyRun(
            id: "a", threadID: "thr_a", threadTitle: "Release 3.4", status: .running, title: "Release 3.4",
            startedAt: now.addingTimeInterval(-10), updatedAt: now,
            progress: [
                AndyProgressStep(id: "s1", label: "Checking builds", state: .done, at: now),
                AndyProgressStep(id: "s2", label: "Running smoke test", state: .running, at: now),
            ]
        )
        let second = AndyRun(
            id: "b", threadID: "thr_b", threadTitle: "Ticket 1990", status: .running, title: "Ticket 1990",
            startedAt: now.addingTimeInterval(-25), updatedAt: now,
            progress: [AndyProgressStep(id: "s1", label: "Reading ticket", state: .running, at: now)]
        )
        let third = AndyRun(
            id: "c", threadID: "thr_c", threadTitle: "Worker turn stuck", status: .waiting, title: "Worker turn stuck",
            startedAt: now.addingTimeInterval(-20), updatedAt: now,
            progress: [AndyProgressStep(id: "s1", label: "Checking lock", state: .running, at: now)]
        )
        let shown = cards([first, second, third])
        XCTAssertEqual(shown.count, 2)
        let releaseCard = shown.first { $0.runID == "a" }
        XCTAssertEqual(releaseCard?.state.kind, .release)
        XCTAssertEqual(releaseCard?.state.otherActive, 2)
        let turnCard = shown.first { $0.runID == "c" }
        XCTAssertEqual(turnCard?.state.kind, .turn)
        XCTAssertEqual(turnCard?.state.otherActive, 2)
    }

    func testMultiPartAskTurnsLiveActivityIntoWaitingWithTitle() {
        let reply = "```ask\n{\"title\":\"Two choices\",\"questions\":[{\"id\":\"q1\",\"question\":\"One?\",\"options\":[\"A\",\"B\"]},{\"id\":\"q2\",\"question\":\"Two?\",\"options\":[\"C\",\"D\"]}]}\n```"
        let card = cards([run("a", .done, for: 60)], showing: ["a"], reply: reply).first
        XCTAssertEqual(card?.state.phase, .waiting)
        XCTAssertEqual(card?.state.line, "Two choices")
    }
}
