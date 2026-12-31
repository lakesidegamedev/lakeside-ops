@testable import Andy
import XCTest

final class AndyRailTests: XCTestCase {
    private func thread(_ id: String, _ age: Double, main: Bool = false, archived: Bool = false) -> AndyThread {
        var thread = AndyThread(id: id, title: id, preview: "", updatedAt: Date(timeIntervalSince1970: 10_000 - age))
        thread.main = main
        thread.archived = archived
        return thread
    }

    func testMainThenWorkingThenRecent() {
        let threads = [thread("old", 900), thread("busy", 500), thread("new", 1), thread("main", 800, main: true)]
        XCTAssertEqual(AndyRailOrder.ids(threads, current: "new", active: ["busy"], held: []), ["main", "busy", "new", "old"])
    }

    func testAChatKeepsItsPlaceWhenSomethingElseMoves() {
        let held = ["main", "a", "b"]
        let threads = [thread("main", 5, main: true), thread("a", 90), thread("b", 1), thread("c", 0)]
        XCTAssertEqual(AndyRailOrder.ids(threads, current: "a", active: ["c"], held: held), ["main", "a", "b", "c"])
    }

    func testPinnedChatsFollowTheMainChatInTheirOwnOrder() {
        let threads = [thread("main", 5, main: true), thread("a", 90), thread("b", 1), thread("c", 0), thread("gone", 0, archived: true)]
        XCTAssertEqual(AndyRailOrder.ids(threads, current: "b", active: [], held: ["main", "b", "a"], pinned: ["c", "gone", "a"]), ["main", "c", "a", "b"])
    }

    func testOldAndArchivedChatsLeaveUnlessOpenOrWorking() {
        var threads = (0..<20).map { thread("t\($0)", Double($0)) }
        threads.append(thread("gone", 0, archived: true))
        let ids = AndyRailOrder.ids(threads, current: "t18", active: ["t15"], held: ["gone", "t19"])
        XCTAssertEqual(Set(ids), Set((0..<7).map { "t\($0)" } + ["t15", "t18"]))
    }
}
