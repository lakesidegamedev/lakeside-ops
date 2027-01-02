import XCTest
import LakesideCore
@testable import Andy

final class AndyUsageTests: XCTestCase {
    func testUsageSummaryDecodesWindowsModelsQuotasAndChart() throws {
        let data = try JSONValue.parse(#"""
        {
          "windows": {
            "24h": {"turns": 12, "inputTokens": 120000, "outputTokens": 15000, "cachedTokens": 90000, "cacheHitPct": 75.0, "p50Seconds": 8.5, "p90Seconds": 22.0, "listPriceUsd": 0.85, "failedTurns": 0},
            "7d": {"turns": 80, "inputTokens": 900000, "outputTokens": 110000, "cachedTokens": 630000, "cacheHitPct": 70.0, "p50Seconds": 11.2, "p90Seconds": 68.0, "listPriceUsd": 4.2, "failedTurns": 2}
          },
          "models": [
            {"provider": "google-ai-ultra", "model": "gemini-helium", "turns": 50, "listPriceUsd": 2.1, "cacheHitPct": 74, "p50Seconds": 9.4},
            {"provider": "claude", "model": "claude-sonnet-5-6", "turns": 30, "listPriceUsd": 2.1, "cacheHitPct": 68, "p50Seconds": 16.0}
          ],
          "quotas": [
            {"provider": "claude", "period": "weekly", "usedPct": 44.5, "remainingPct": 55.5, "resetsAt": 1800100000, "state": "open"}
          ],
          "everywhere": {
            "windows": {
              "24h": {"compressionTokens": 12000},
              "7d": {"compressionTokens": 84000}
            },
            "compressionTokens": 84000
          },
          "note": "Prices are public list prices, used to compare models. The studio pays flat plans."
        }
        """#)
        let summary = AndyUsageSummary(data)
        XCTAssertEqual(summary.day.turns, 12)
        XCTAssertEqual(summary.day.totalTokens, 135000)
        XCTAssertEqual(summary.day.p50Seconds, 8.5)
        XCTAssertEqual(summary.day.p90Seconds, 22.0)
        XCTAssertEqual(summary.week.failedTurns, 2)
        XCTAssertEqual(summary.week.p50Seconds, 11.2)
        XCTAssertEqual(summary.week.p90Seconds, 68.0)
        XCTAssertEqual(summary.compressionDay, 12000)
        XCTAssertEqual(summary.compressionWeek, 84000)
        XCTAssertEqual(summary.models.count, 2)
        XCTAssertEqual(summary.models.first?.cacheHitPct, 74)
        XCTAssertEqual(summary.models.first?.p50Seconds, 9.4)
        XCTAssertEqual(summary.quotas.first?.usedPct, 44.5)
        XCTAssertNotNil(summary.modelChart)
        XCTAssertEqual(AndyUsageSummary.compactTokens(1_500_000), "1.5M")
        XCTAssertEqual(AndyUsageSummary.compactTokens(45_200), "45K")
        XCTAssertEqual(AndyUsageSummary.usd(4.2), "$4.20")
        XCTAssertEqual(AndyUsageSummary.formatSeconds(8.5), "8.5s")
        XCTAssertEqual(AndyUsageSummary.formatSeconds(68.0), "1:08")
    }
}
