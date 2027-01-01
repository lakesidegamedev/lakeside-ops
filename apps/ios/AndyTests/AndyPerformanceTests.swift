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

    /// Six agents at work for a few seconds. Each of these events used to draw every screen again, several times over.
    func testManyAgentsAtWorkDrawTheScreensOnlyNowAndThen() throws {
        let store = store()
        let now = Date()
        store.runs = (0..<6).map {
            AndyRun(id: "run_\($0)", threadID: "thr_\($0)", threadTitle: "Job \($0)", status: .running, title: "Job", startedAt: now, updatedAt: now, progress: [])
        }
        var announced = 0
        store.objectWillChange.sink { announced += 1 }.store(in: &watchers)
        for step in 0..<40 {
            for agent in 0..<6 {
                let id = JSONValue.string("step_\(step)")
                for state in ["running", "done"] {
                    store.receive("run.progress", ["step": .object(["id": id, "label": .string("Reading file \(step)"), "state": .string(state)])], runID: "run_\(agent)", threadID: "thr_\(agent)")
                }
                store.receive("run.note", ["note": .string("Part \(step)")], runID: "run_\(agent)", threadID: "thr_\(agent)")
            }
        }
        // 720 events, which arrive here within a blink.
        XCTAssertLessThan(announced, 12)
        // Nothing is lost while it waits.
        XCTAssertEqual(store.runs.first { $0.id == "run_3" }?.progress.count, 40)
        XCTAssertEqual(store.runs.first { $0.id == "run_3" }?.note, "Part 39")
        store.deliverSteps()

        announced = 0
        store.receive("run.completed", [:], runID: "run_3", threadID: "thr_3")
        XCTAssertGreaterThan(announced, 0)
        XCTAssertEqual(store.runs.first { $0.id == "run_3" }?.status, .done)
    }

    func testTheOpenConversationIsShownSoonerThanTheRest() {
        var pace = AndyStepsPace()
        let now = Date()
        XCTAssertEqual(pace.wait(open: false, now: now), 0)
        pace.said(at: now)
        XCTAssertEqual(pace.wait(open: true, now: now), AndyStepsPace.near)
        XCTAssertEqual(pace.wait(open: false, now: now), AndyStepsPace.far)
        XCTAssertEqual(pace.wait(open: false, now: now.addingTimeInterval(2)), 0)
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

    func testAJobThatKeepsEndingIsNotFollowedInALoop() {
        var pace = AndyFollowPace()
        let start = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(pace.allows("card", now: start))
        pace.ended("card", now: start)
        XCTAssertFalse(pace.allows("card", now: start.addingTimeInterval(1.5)))
        XCTAssertTrue(pace.allows("card", now: start.addingTimeInterval(20)))
        XCTAssertTrue(pace.allows("another", now: start))
        pace.ended("card", now: start)
        XCTAssertFalse(pace.allows("card", now: start.addingTimeInterval(30)))
        for _ in 0..<20 { pace.ended("card", now: start) }
        XCTAssertTrue(pace.allows("card", now: start.addingTimeInterval(AndyFollowPace.longest)))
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
final class AndyCardTests: XCTestCase {
    private func watch(_ id: String, _ state: AndyWatch.State, at seconds: Double = 0) -> AndyWatch {
        AndyWatch(id: id, threadID: "thr", title: id, state: state, startedAt: Date(timeIntervalSinceReferenceDate: seconds))
    }

    func testAHiddenCardStaysAwayUntilItHasSomethingNewToSay() {
        var cards = AndyHiddenCards()
        cards.hide("a", .calm)
        XCTAssertTrue(cards.hides("a", .calm))
        XCTAssertFalse(cards.hides("a", .failed))
        XCTAssertFalse(cards.hides("a", .decision))
        cards.saw("a", .failed)
        // Back for good, not only while it is failing.
        XCTAssertFalse(cards.hides("a", .calm))

        cards.hide("b", .failed)
        XCTAssertTrue(cards.hides("b", .failed))
        cards.saw("b", .calm)
        XCTAssertFalse(cards.hides("b", .failed))

        cards.hide("c", .decision)
        XCTAssertFalse(cards.hides("c", .decision))
    }

    func testHiddenCardsAreRememberedAcrossLaunches() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "andy-hidden-test"))
        defaults.removePersistentDomain(forName: "andy-hidden-test")
        var cards = AndyHiddenCards()
        cards.hide("a", .calm)
        cards.save(defaults)
        XCTAssertTrue(AndyHiddenCards.load(defaults).hides("a", .calm))
    }

    func testSeveralRunningJobsFoldTogetherAndDecisionsStandAlone() {
        let placed = ["m1": [watch("a", .checking), watch("done", .done)], "m2": [watch("b", .watching, at: 1), watch("ask", .ready, at: 2)]]
        let shelves = AndyWatch.shelves(placed, deciding: ["ask"]) { _ in false }
        XCTAssertEqual(shelves[""]?.rest.map(\.id), ["a", "b"])
        XCTAssertEqual(shelves["m1"]?.rest.map(\.id), ["done"])
        XCTAssertEqual(shelves["m2"]?.deciding.map(\.id), ["ask"])
        XCTAssertEqual(shelves["m2"]?.rest ?? [], [])
    }

    func testOneRunningJobStaysUnderItsReplyAndHiddenOnesAreGone() {
        let placed = ["m1": [watch("a", .checking)], "m2": [watch("b", .watching), watch("ask", .ready)]]
        let shelves = AndyWatch.shelves(placed, deciding: ["ask"]) { $0.id != "a" }
        XCTAssertEqual(shelves["m1"]?.rest.map(\.id), ["a"])
        XCTAssertEqual(shelves["m2"]?.rest ?? [], [])
        // A decision cannot be hidden.
        XCTAssertEqual(shelves["m2"]?.deciding.map(\.id), ["ask"])
    }

    func testAHiddenWatchComesBackWhenItFails() throws {
        let store = AndyStore(fixtures: true)
        store.watches = [watch("a", .checking)]
        store.hide(store.watches[0])
        XCTAssertTrue(store.hides(store.watches[0]))
        store.watches = [watch("a", .trouble)]
        XCTAssertFalse(store.hides(store.watches[0]))
        XCTAssertTrue(store.hidden.isEmpty)
    }
}

final class AndySteadyNeedsTests: XCTestCase {
    private let start = Date(timeIntervalSinceReferenceDate: 1000)

    private func approval(_ id: String, target: String? = nil) -> AndyApproval {
        AndyApproval(
            id: id, runID: "run_" + id, threadID: "thr", revision: 1, title: "Merge", summary: "Merge it",
            targetLabel: target, choices: [], status: .pending, createdAt: Date(timeIntervalSinceReferenceDate: 0)
        )
    }

    func testAMissingItemStaysForTwentySecondsAndANewOneShowsAtOnce() {
        var needs = AndySteadyNeeds()
        needs.look(pending: [approval("a"), approval("b")], answered: [], now: start)
        XCTAssertEqual(needs.items.map(\.id), ["a", "b"])
        needs.look(pending: [approval("a")], answered: [], now: start.addingTimeInterval(1))
        XCTAssertEqual(needs.items.map(\.id), ["a", "b"])
        XCTAssertEqual(needs.nextDrop, start.addingTimeInterval(21))
        needs.look(pending: [approval("a"), approval("c")], answered: [], now: start.addingTimeInterval(5))
        XCTAssertEqual(needs.items.map(\.id), ["c", "a", "b"])
        needs.look(pending: [approval("a"), approval("c")], answered: [], now: start.addingTimeInterval(22))
        XCTAssertEqual(needs.items.map(\.id), ["c", "a"])
        XCTAssertNil(needs.nextDrop)
    }

    func testAnItemThatComesBackKeepsItsPlaceAndTheWaitStartsOver() {
        var needs = AndySteadyNeeds()
        needs.look(pending: [approval("a"), approval("b")], answered: [], now: start)
        needs.look(pending: [approval("a")], answered: [], now: start.addingTimeInterval(1))
        needs.look(pending: [approval("a"), approval("b")], answered: [], now: start.addingTimeInterval(10))
        XCTAssertEqual(needs.items.map(\.id), ["a", "b"])
        needs.look(pending: [approval("a")], answered: [], now: start.addingTimeInterval(25))
        XCTAssertEqual(needs.items.count, 2)
    }

    func testAnAnswerCountsAtOnceAndTheSameThingCountsOnce() {
        var needs = AndySteadyNeeds()
        needs.look(pending: [approval("a", target: "owner/repo#7"), approval("b", target: "owner/repo#7")], answered: [], now: start)
        XCTAssertEqual(needs.items.count, 1)
        needs.look(pending: [], answered: ["a"], now: start.addingTimeInterval(1))
        XCTAssertEqual(needs.items.count, 0)
    }
}

final class AndyMakerTests: XCTestCase {
    func testTheModelCarriesItsMakersMark() {
        XCTAssertEqual(AndyMaker(model: "antigravity/gemini-4-hydrogen", provider: nil, place: nil)?.brand, .gemini)
        XCTAssertEqual(AndyMaker(model: "antigravity/pro", provider: nil, place: nil)?.brand, .gemini)
        XCTAssertEqual(AndyMaker(model: "antigravity/claude-opus-5-6", provider: nil, place: nil)?.brand, .claude)
        XCTAssertEqual(AndyMaker(model: "pro", provider: "antigravity", place: nil)?.brand, .gemini)
        XCTAssertNil(AndyMaker(model: nil, provider: "antigravity", place: "EU"))
    }

    func testAPlaceShowsOnlyWhenTheServerSendsOne() {
        XCTAssertEqual(AndyMaker(model: "claude-opus-5-6", provider: nil, place: nil)?.line, "Claude Opus 5.6")
        XCTAssertEqual(AndyMaker(model: "claude-opus-5-6", provider: nil, place: "EU")?.line, "Claude Opus 5.6 · EU")
        XCTAssertNil(AndyWire.route(.object(["level": .string("high"), "model": .string("pro")]))?.place)
        XCTAssertEqual(AndyWire.route(.object(["level": .string("high"), "place": .string("US")]))?.place, "US")
    }

    func testAndyCacheServesFromMemoryAndClearsCleanly() throws {
        AndyCache.clear()
        let key = "perf_test_cache"
        let value = try JSONValue.parse(#"{"ok":true,"count":42}"#)
        AndyCache.save(key, value)
        XCTAssertEqual(AndyCache.load(key), value)
        XCTAssertNotNil(AndyCache.savedAt(key))
        AndyCache.settle()
        AndyCache.clearMemory()
        XCTAssertEqual(AndyCache.load(key), value)
        AndyCache.clear()
        XCTAssertNil(AndyCache.load(key))
    }

    func testIncrementalStreamingParserMatchesFullParse() {
        let sample = """
        First paragraph with **bold** details and enough words to cross the incremental streaming threshold cleanly while staying readable.

        Second paragraph explaining the root cause clearly with extra context so the prefix cache engages across multiple blocks.

        ```json
        {"kept": true,

        "still_inside_fence": true}
        ```

        Final live line still streaming in
        """
        XCTAssertEqual(
            AndyBlockParser.parse(sample, streaming: true),
            AndyBlockParser.parse(sample, streaming: false).map { block in block }
        )
    }

    func testImageCacheIsBounded() {
        XCTAssertEqual(AndyImageCache.shared.countLimit, 40)
        XCTAssertEqual(AndyImageCache.shared.totalCostLimit, 40 * 1024 * 1024)
    }
}
