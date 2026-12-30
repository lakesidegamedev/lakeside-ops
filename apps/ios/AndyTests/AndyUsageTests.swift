import XCTest
import LakesideCore
@testable import Andy

final class AndyUsageTests: XCTestCase {
    func testAWeekOfUseAndThePlansAreRead() throws {
        let value = try JSONValue.parse(#"{"windows":{"7d":{"turns":12,"inputTokens":900,"outputTokens":100,"cacheHitPct":88.5}},"models":[{"provider":"ollama-cloud","model":"deepseek-v4.1-flash:1214","turns":11},{"provider":"x","model":"","turns":1}],"quotas":[{"provider":"claude","period":"weekly","usedPct":140,"resetsAt":1900000000,"state":"hard"},{"provider":"claude","period":"session"}]}"#)
        let router = try JSONValue.parse(#"{"savedPct":{"always_opus":91.2}}"#)
        let usage = try XCTUnwrap(AndyUsage(value, router: router))
        XCTAssertEqual(usage.turns, 12)
        XCTAssertEqual(usage.tokens, 1000)
        XCTAssertEqual(usage.cached, 88.5)
        XCTAssertEqual(usage.saved, 91.2)
        XCTAssertEqual(usage.models.map(\.turns), [11])
        XCTAssertEqual(usage.plans.map(\.name), ["Claude"])
        XCTAssertEqual(usage.plans.first?.used, 100)
    }

    func testAnOlderServerShowsNothing() {
        XCTAssertNil(AndyUsage(.object([:])))
        XCTAssertNil(AndyUsage(.null))
    }
}
