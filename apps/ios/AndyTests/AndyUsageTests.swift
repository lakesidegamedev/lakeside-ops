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

    func testEveryPlanShowsItsOwnLinesOrTheUsualOnes() throws {
        let value = try JSONValue.parse(#"{"windows":{"7d":{"turns":1}},"everywhere":{"providers":[{"name":"claude","day":{"inputTokens":5,"outputTokens":1},"week":{"calls":3,"inputTokens":50,"outputTokens":10}},{"name":"ollama-cloud","week":{"calls":9}},{"name":"unknown","week":{"calls":1}}],"surfaces":[{"name":"dev-bot"},{"name":"app"}]},"limits":[{"provider":"claude","soft":60,"hard":90,"dailyTokens":1000}],"defaultLimits":{"soft":81,"hard":96}}"#)
        let usage = try XCTUnwrap(AndyUsage(value))
        XCTAssertEqual(usage.providers.map(\.id), ["claude", "ollama-cloud"])
        XCTAssertEqual(usage.providers[0].tokens, 60)
        XCTAssertEqual(usage.providers[0].today, 6)
        XCTAssertEqual(usage.providers[0].hard, 90)
        XCTAssertEqual(usage.providers[0].daily, 1000)
        XCTAssertEqual(usage.providers[1].soft, 81)
        XCTAssertNil(usage.providers[1].daily)
        XCTAssertEqual(usage.rooms, ["dev-bot"])
    }

    func testPeopleAreOnlyOfferedWhatTheirGroupMayHave() throws {
        let value = try JSONValue.parse(#"{"othersAllowed":true,"levers":[{"key":"lore","about":"Lore"},{"key":"work","about":"Work"}],"tiers":[{"key":"creator","dailyLimit":10,"on":["lore"],"possible":["lore"]}],"users":[{"id":"usr_1","name":"Sam","tier":"creator","dailyLimit":10,"ownLimit":null,"usedToday":2,"devices":0,"on":["lore"],"overrides":[]}]}"#)
        let access = try XCTUnwrap(AndyAccess(value))
        XCTAssertEqual(access.levers(for: "creator").map(\.id), ["lore"])
        XCTAssertEqual(access.people.first?.usedToday, 2)
        XCTAssertEqual(access.people.first?.ownLimit, false)
        XCTAssertNil(AndyAccess(.null))
    }

    func testAChangeSaysExactlyWhatItChanges() {
        let own = AndyAccessChange.own(person: "usr_1", lever: "code", on: false).request
        XCTAssertEqual(own.method, "PATCH")
        XCTAssertEqual(own.path, "users/usr_1")
        XCTAssertEqual(own.body, ["lever": .object(["name": .string("code"), "enabled": .bool(false)])])
        XCTAssertEqual(AndyAccessChange.daily(person: "usr_1", nil).request.body, ["daily": .null])
        XCTAssertEqual(AndyAccessChange.open(false).request.body?["lever"], .string("others"))
        XCTAssertEqual(AndySteps.with(77, [50, 100]), [50, 77, 100])
    }

    func testARequestSaysWhoAskedAndHowItWent() throws {
        let value = try JSONValue.parse(#"{"items":[{"id":"a","at":100,"source":"people","kind":"tool","who":"Sam","title":"lore_country","asked":"Canada","outcome":"limit"},{"id":"b","at":90,"source":"dev-bot","kind":"turn","title":"","model":"claude-sonnet-5-6","outcome":"completed"},{"id":""}],"nextBefore":90}"#)
        let page = AndyRequestPage(value)
        XCTAssertEqual(page.items.map(\.title), ["Sam: lore country", "#dev-bot"])
        XCTAssertEqual(page.items[0].detail, "Canada, over the daily limit")
        XCTAssertTrue(page.items[0].failed)
        XCTAssertEqual(page.before, 90)
    }
}
