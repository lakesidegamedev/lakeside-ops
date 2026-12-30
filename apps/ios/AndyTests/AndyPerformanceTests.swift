import Combine
import XCTest
import LakesideCore
@testable import Andy

/// What a redraw costs is mostly how often the store announces a change.
@MainActor
final class AndyPerformanceTests: XCTestCase {
    private var watchers: Set<AnyCancellable> = []

    private func store() -> AndyStore {
        let store = AndyStore(fixtures: true)
        store.simulateLatency = false
        return store
    }

    func testWritingBackWhatIsAlreadyThereSaysNothing() {
        let store = store()
        var announced = 0
        store.objectWillChange.sink { announced += 1 }.store(in: &watchers)
        store.threads = store.threads
        store.runs = store.runs
        store.messages = store.messages
        store.alerts = store.alerts
        store.connected = store.connected
        store.selectedThreadID = store.selectedThreadID
        store.lastError = store.lastError
        XCTAssertEqual(announced, 0)
        store.lastError = "Something"
        XCTAssertEqual(announced, 1)
    }

    func testAStreamingWordReachesOnlyItsOwnRow() throws {
        let store = store()
        func send(_ name: String, _ data: [String: JSONValue]) {
            store.receive(name, data.merging(["messageId": .string("msg_live")]) { first, _ in first }, runID: "run_running", threadID: "thr_turn")
            store.deliverWords()
        }
        func written() -> AndyMessage? { store.messages["thr_turn"]?.first { $0.id == "msg_live" } }

        send("message.started", [:])
        send("message.delta", ["delta": .string("Turns ")])
        let box = store.liveText(for: try XCTUnwrap(written()))
        XCTAssertEqual(box.text, "Turns ")

        var everything = 0, words = 0
        store.objectWillChange.sink { everything += 1 }.store(in: &watchers)
        store.streamed.sink { words += 1 }.store(in: &watchers)
        send("message.delta", ["delta": .string("are quicker")])
        XCTAssertEqual(everything, 0)
        XCTAssertEqual(words, 1)
        XCTAssertEqual(box.text, "Turns are quicker")
        XCTAssertEqual(written()?.text, "Turns are quicker")

        send("message.completed", ["text": .string("Turns are quicker."), "status": .string("final")])
        XCTAssertGreaterThan(everything, 0)
        XCTAssertEqual(written()?.text, "Turns are quicker.")
    }

    func testQuietLooksGetRarerAndNewsBringsThemBack() {
        var pace = AndyPollPace()
        XCTAssertEqual(pace.wait, AndyPollPace.quick)
        pace.heard(news: false)
        XCTAssertEqual(pace.wait, AndyPollPace.quick * 2)
        for _ in 0..<10 { pace.heard(news: false) }
        XCTAssertEqual(pace.wait, AndyPollPace.slowest)
        pace.heard(news: true)
        XCTAssertEqual(pace.wait, AndyPollPace.quick)
    }

    func testAFinishedPieceOfTextIsWorkedOnOnce() {
        let memo = AndyMemo<Int>(limit: 4)
        var made = 0
        for _ in 0..<3 { XCTAssertEqual(memo.value(for: "same") { made += 1; return 7 }, 7) }
        XCTAssertEqual(made, 1)
        XCTAssertEqual(AndyBlockParser.parse("**Done.**"), AndyBlockParser.parse("**Done.**"))
    }

    func testARunningWatchCountsInMinutes() {
        XCTAssertEqual(AndyWatch.soFar(30), "under a minute")
        XCTAssertEqual(AndyWatch.soFar(95), "1 min")
        XCTAssertEqual(AndyWatch.soFar(7500), "2 h 5 min")
    }
}

@MainActor
final class AndySpinTests: XCTestCase {
    private let start = Date(timeIntervalSinceReferenceDate: 1000)

    func testAnAnswerStartsOnceAndSettlesOnce() throws {
        let book = AndySpinBook()
        let first = try XCTUnwrap(book.start("a", count: 4, at: start))
        // Asked again after a cancelled task or a thread switch: the same spin, not a new one.
        XCTAssertEqual(book.start("a", count: 4, at: start.addingTimeInterval(5)), first)
        let landing = try XCTUnwrap(book.land("a", on: 2, at: start.addingTimeInterval(1)))
        XCTAssertEqual(book.land("a", on: 3, at: start.addingTimeInterval(1.2)), landing)
        XCTAssertNotNil(landing.rests)
        XCTAssertTrue(book.settle("a"))
        XCTAssertFalse(book.settle("a"))
        XCTAssertTrue(book.settled("a"))
        XCTAssertNil(book.start("a", count: 4, at: start.addingTimeInterval(60)))
        XCTAssertNotNil(book.start("b", count: 4, at: start))
    }
}
