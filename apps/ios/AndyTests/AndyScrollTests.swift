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
}
