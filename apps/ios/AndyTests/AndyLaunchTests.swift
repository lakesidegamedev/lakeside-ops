import XCTest
@testable import Andy

@MainActor
final class AndyLaunchTests: XCTestCase {
    func testDeepLinksRouteToExactTargets() throws {
        let launch = AndyLaunch.shared
        let cases: [(String, AndyLaunch.Target)] = [
            ("andy://thread/thr_123/msg_456", .thread("thr_123", messageID: "msg_456")),
            ("andy://thread/thr_123", .thread("thr_123", messageID: nil)),
            ("andy://approval/appr_99", .approval("appr_99")),
            ("andy://activity", .activity),
            ("andy://alerts", .alerts),
            ("andy://settings", .settings),
            ("andy://usage", .usage),
            ("andy://smoke", .smoke),
        ]
        for (raw, expected) in cases {
            launch.target = nil
            launch.open(try XCTUnwrap(URL(string: raw)))
            XCTAssertEqual(launch.target, expected, "Failed for \(raw)")
        }
    }
}
