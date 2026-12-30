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
}
