import XCTest
@testable import Andy

final class AndyScrollTests: XCTestCase {
    /// Showing or hiding something of any size up to this never undoes the choice that caused it.
    func testASmallShiftNeverFlipsTheEndBackAndForth() {
        for start in stride(from: CGFloat(-60), through: 200, by: 1) {
            for shift in stride(from: CGFloat(-48), through: 48, by: 4) {
                var pinned = true, flips = 0
                for step in 0..<20 {
                    let near = AndyScrollMemory.near(gap: start + (step % 2 == 0 ? 0 : shift), touching: true, pinned: pinned)
                    if near != pinned { flips += 1; pinned = near }
                }
                XCTAssertLessThanOrEqual(flips, 1, "\(start) \(shift)")
            }
        }
    }

    func testALongChatDrawsItsNewestPartAndGrowsOnlyUpwards() {
        let ids = (0..<120).map { "m\($0)" }
        XCTAssertEqual(AndyWindow.start([], oldest: nil, wanted: nil), 0)
        XCTAssertEqual(AndyWindow.start(Array(ids.prefix(12)), oldest: nil, wanted: nil), 0)
        XCTAssertEqual(AndyWindow.start(ids, oldest: nil, wanted: nil), 80)
        // A new message at the end leaves the top alone.
        XCTAssertEqual(AndyWindow.start(ids + ["new"], oldest: "m80", wanted: nil), 80)
        // A message from a search is drawn, with a little before it.
        XCTAssertEqual(AndyWindow.start(ids, oldest: "m80", wanted: "m30"), 25)
        XCTAssertEqual(AndyWindow.start(ids, oldest: "m80", wanted: "m2"), 0)
        XCTAssertEqual(AndyWindow.start(ids, oldest: "m80", wanted: "m100"), 80)
        XCTAssertEqual(AndyWindow.start(ids, oldest: "gone", wanted: "gone too"), 80)
    }
}
