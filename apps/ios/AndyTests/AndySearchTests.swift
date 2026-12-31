import XCTest
import LakesideCore
@testable import Andy

final class AndySearchTests: XCTestCase {
    private func hit(_ thread: String, message: String?, title: String = "Harbor") -> AndySearchHit {
        var value: [String: JSONValue] = [
            "kind": .string(message == nil ? "title" : "message"), "threadId": .string(thread), "threadTitle": .string(title),
            "createdAt": .string("2030-01-01T10:00:00Z"), "excerpt": .string("the harbor wall")
        ]
        if let message { value["messageId"] = .string(message) }
        return AndySearchHit(.object(value))!
    }

    private func page(_ hits: [AndySearchHit], next: String?) -> AndySearchPage {
        var page = AndySearchPage()
        page.hits = hits
        page.next = next
        return page
    }

    private func thread(_ id: String, _ title: String, preview: String = "") -> AndyThread {
        AndyThread(id: id, title: title, preview: preview, updatedAt: Date())
    }

    func testAConversationIsListedOnceForOneMatch() {
        let threads = [thread("a", "Harbor plan"), thread("b", "Rail", preview: "Near the harbor"), thread("c", "Roads", preview: "The harbor road"), thread("d", "Parks")]
        let hits = [hit("b", message: "msg_1"), hit("d", message: nil)]
        XCTAssertEqual(AndySearchMerge.local(threads, query: " Harbor ", hits: hits).map(\.id), ["a", "c", "d"])
        XCTAssertEqual(AndySearchMerge.local(threads, query: "", hits: hits).count, 4)
        XCTAssertEqual(AndySearchMerge.local(threads, query: "harbor", hits: []).map(\.id), ["a", "b", "c"])
    }

    func testTitlesTheListDoesNotReachAreShownToo() {
        let hits = [hit("a", message: nil), hit("old", message: nil), hit("old", message: "msg_1")]
        XCTAssertEqual(AndySearchMerge.elsewhere(hits, known: [thread("a", "Harbor")]).map(\.threadID), ["old"])
        XCTAssertEqual(AndySearchMerge.messages(hits).map(\.messageID), ["msg_1"])
    }

    func testTheNextPageRepeatsNothing() {
        var first = page([hit("a", message: "msg_1"), hit("a", message: "msg_2")], next: "9.2")
        first.add(page([hit("a", message: "msg_2"), hit("b", message: "msg_3")], next: nil))
        XCTAssertEqual(first.hits.map(\.messageID), ["msg_1", "msg_2", "msg_3"])
        XCTAssertNil(first.next)
    }

    func testBrokenResultsAreLeftOut() {
        XCTAssertNil(AndySearchHit(.object(["threadId": .string("a")])))
        XCTAssertNil(AndySearchHit(.object(["kind": .string("message"), "threadId": .string("a"), "createdAt": .string("2030-01-01T10:00:00Z")])))
    }

    func testTheWordsAreMarkedInOrderWithoutOverlaps() {
        let text = "Harbor walls and a harbor"
        func marked(_ words: [String]) -> [String] { AndySearchMerge.ranges(of: words, in: text).map { String(text[$0]) } }
        XCTAssertEqual(marked(["harbor", "wall"]), ["Harbor", "wall", "harbor"])
        XCTAssertEqual(marked(["harbor", "arb"]), ["Harbor", "harbor"])
        XCTAssertEqual(marked([""]), [])
        XCTAssertEqual(marked(["bridge"]), [])
    }

    func testPinsComeFirstAndHaveALimit() {
        let defaults = UserDefaults(suiteName: "andy-pins-test")!
        defaults.removePersistentDomain(forName: "andy-pins-test")
        var pins = AndyPins()
        pins.toggle("a")
        pins.toggle("c")
        let threads = ["a", "b", "c", "d"].map { thread($0, $0) }
        XCTAssertEqual(pins.sorted(threads).map(\.id), ["c", "a", "b", "d"])
        pins.save(defaults)
        XCTAssertEqual(AndyPins.load(defaults), pins)
        pins.toggle("c")
        XCTAssertEqual(pins.ids, ["a"])
        for number in 0..<20 { pins.toggle("x\(number)") }
        XCTAssertEqual(pins.ids.count, AndyPins.limit)
        XCTAssertFalse(pins.toggle("one more"))

        var order = AndyPins(ids: ["a", "b", "c"])
        order.move("c", by: -1)
        order.move("a", by: -1)
        XCTAssertEqual(order.ids, ["a", "c", "b"])
        var first = threads[0], second = threads[1], gone = threads[2]
        (first.pinned, second.pinned, gone.pinned, gone.archived) = (4, 1, 0, true)
        XCTAssertEqual(AndyPins.placed([first, second, gone, threads[3]]).ids, [second.id, first.id])
        XCTAssertTrue(AndyPins.handOver(defaults))
        XCTAssertFalse(AndyPins.handOver(defaults))
    }

    @MainActor
    func testTheReadingPlaceIsTheFirstMessageOnScreenAndTheEndIsNoPlace() {
        let places = AndyPlaces()
        places.viewTop = 100
        places.rows = [
            "1": CGRect(x: 0, y: -300, width: 300, height: 200),
            "2": CGRect(x: 0, y: -50, width: 300, height: 300),
            "3": CGRect(x: 0, y: 260, width: 300, height: 100)
        ]
        places.note("a", messages: ["1", "2", "3"], viewBottom: 700, gap: 500)
        XCTAssertEqual(places["a"]?.message, "2")
        XCTAssertEqual(places["a"]?.anchor ?? 0, -0.5, accuracy: 0.001)
        places.move(from: "a", to: "b")
        XCTAssertNil(places["a"])
        places.note("b", messages: ["1", "2", "3"], viewBottom: 700, gap: 3)
        XCTAssertNil(places["b"])
    }
}
