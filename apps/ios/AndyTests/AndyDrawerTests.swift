import XCTest
@testable import Andy

@MainActor
final class AndyDrawerTests: XCTestCase {
    func testTheGlideStartsWhereTheFingerLeftItAndStopsAtItsGoal() {
        let glide = AndyGlide(from: 0.4, to: 1, speed: 2)
        XCTAssertEqual(glide.place(at: 0), 0.4, accuracy: 0.0001)
        XCTAssertEqual(glide.speed(at: 0), 2, accuracy: 0.0001)
        XCTAssertEqual(glide.place(at: 1), 1, accuracy: 0.001)
        XCTAssertFalse(glide.finished(at: 0.05))
        XCTAssertTrue(glide.finished(at: 1))
    }

    func testAFlickDecidesByDirectionAndASlowDragByDistance() {
        XCTAssertTrue(AndyGlide.lands(open: 0.1, speed: 1.5))
        XCTAssertFalse(AndyGlide.lands(open: 0.9, speed: -1.5))
        XCTAssertTrue(AndyGlide.lands(open: 0.6, speed: 0))
        XCTAssertFalse(AndyGlide.lands(open: 0.4, speed: 0))
    }

    func testTheShelfPutsLiveWorkFirstAndTheRestNewestFirst() {
        let store = AndyStore(fixtures: true)
        let shelf = AndyThreadShelf.build(from: store)
        XCTAssertFalse(shelf.live.isEmpty)
        XCTAssertTrue(shelf.live.allSatisfy { $0.run?.status.isActive == true })
        XCTAssertTrue(shelf.earlier.allSatisfy { $0.run == nil })
        let dates = shelf.earlier.map(\.thread.updatedAt)
        XCTAssertEqual(dates, dates.sorted(by: >))
        XCTAssertEqual(shelf, AndyThreadShelf.build(from: store))
    }

    func testThreadsOfTheMainChatSitUnderItUntilTheyAreClosed() async {
        let store = AndyStore(fixtures: true)
        var main = AndyThread(id: "thr_home", title: "Main chat", preview: "", updatedAt: Date())
        main.main = true
        var done = AndyThread(id: "thr_kid", title: "Runoff pages", preview: "Fixed.", updatedAt: Date().addingTimeInterval(-60), parentThreadID: "thr_home")
        done.job = "failed"
        store.threads = store.threads.filter { !$0.main } + [main, done]
        let shelf = AndyThreadShelf.build(from: store)
        XCTAssertEqual(shelf.main?.id, "thr_home")
        XCTAssertEqual(shelf.linked.map(\.id), ["thr_kid"])
        XCTAssertEqual(shelf.linked.first?.closes, true)
        XCTAssertEqual(shelf.linked.first?.standing, .failed)
        XCTAssertFalse((shelf.live + shelf.earlier).contains { $0.id == "thr_kid" })
        await store.archiveThread("thr_kid")
        XCTAssertTrue(AndyThreadShelf.build(from: store).linked.isEmpty)
    }

    func testAPushTokenIsWrittenTheWayAppleReadsIt() {
        XCTAssertEqual(AndyPush.hex(Data([0, 10, 255])), "000aff")
    }

    func testFinishedJobsFoldIntoOneLineAndOpenOnesStay() {
        let store = AndyStore(fixtures: true)
        var main = AndyThread(id: "thr_home", title: "Main chat", preview: "", updatedAt: Date())
        main.main = true
        var done = AndyThread(id: "thr_done", title: "Runoff pages", preview: "Fixed.", updatedAt: Date(), parentThreadID: "thr_home")
        done.job = "done"
        var asks = AndyThread(id: "thr_asks", title: "Bank lending", preview: "", updatedAt: Date(), parentThreadID: "thr_home")
        asks.job = "waiting"
        store.threads = [main, done, asks]
        let shelf = AndyThreadShelf.build(from: store)
        XCTAssertEqual(shelf.ended.map(\.id), ["thr_done"])
        XCTAssertEqual(shelf.linked.map(\.id), ["thr_asks"])
        // A job that waits for its checks is not finished, and has no tick.
        XCTAssertEqual(AndyThreadRow(thread: done, rests: "Waiting for the checks on PR #7").standing, .queued)
    }
}
