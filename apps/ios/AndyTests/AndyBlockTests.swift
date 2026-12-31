import XCTest
import LakesideCore
@testable import Andy

@MainActor
final class AndyBlockTests: XCTestCase {
    func testNativeBlocksParseAndTheRestStaysText() {
        let text = """
        Turns are **quicker**.

        ```chart
        {"type":"bar","title":"Tickets","x":["Mon","Tue"],"series":[{"name":"Closed","values":[4,7]}]}
        ```
        ```stats
        [{"label":"Open","value":"12","change":"-3","good":true}]
        ```
        | Name | Count |
        |---|--:|
        | Bugs | 4 |

        ```ask
        {"question":"Next?","options":["Bugs","Ideas"]}
        ```
        """
        let blocks = AndyBlockParser.parse(text)
        XCTAssertEqual(blocks.count, 5)
        guard case .paragraph = blocks[0], case .chart(let chart) = blocks[1], case .stats(let stats) = blocks[2],
              case .table(let header, let rows) = blocks[3], case .choice(let choice) = blocks[4] else { return XCTFail("\(blocks)") }
        XCTAssertEqual(chart.series.first?.values, [4, 7])
        XCTAssertEqual(stats.first?.good, true)
        XCTAssertEqual(header, ["Name", "Count"])
        XCTAssertEqual(rows, [["Bugs", "4"]])
        XCTAssertEqual(choice.options, ["Bugs", "Ideas"])
        XCTAssertEqual(AndyText.plain(text), "Turns are quicker. Next?")
    }

    func testAHalfWrittenBlockShowsAPlaceholderNotCode() {
        XCTAssertEqual(AndyBlockParser.parse("Here.\n```chart\n{\"type\":", streaming: true).last, .pending("chart"))
        XCTAssertEqual(AndyBlockParser.parse("Here.\n```swift\nlet a", streaming: true).last, .code("let a", language: "swift"))
    }

    func testAChartThatDoesNotAddUpIsNeverDrawn() throws {
        let uneven = try JSONValue.parse(#"{"type":"line","x":["a","b","c"],"series":[{"name":"n","values":[1,2]}]}"#)
        XCTAssertNil(AndyChart(uneven))
        let negative = try JSONValue.parse(#"{"type":"donut","x":["a","b"],"series":[{"name":"n","values":[1,-2]}]}"#)
        XCTAssertNil(AndyChart(negative))
        guard case .code = AndyBlockParser.parse("```chart\nnot json\n```").first else { return XCTFail("shown as code instead") }
    }

    func testChartLabelsReadNaturally() throws {
        func chart(_ unit: String) throws -> AndyChart {
            try XCTUnwrap(AndyChart(JSONValue.parse(#"{"type":"line","unit":"\#(unit)","x":["a","b"],"series":[{"name":"n","values":[1,2]}]}"#)))
        }
        XCTAssertEqual(try chart("$").label(-40), "-$40")
        XCTAssertEqual(try chart("%").label(8), "8%")
        XCTAssertEqual(try chart("s").label(39), "39 s")
    }

    func testTheGoalLabelKeepsClearOfTheLine() throws {
        func chart(_ values: String) throws -> AndyChart {
            try XCTUnwrap(AndyChart(JSONValue.parse(#"{"type":"line","target":45,"x":["a","b","c","d","e","f"],"series":[{"name":"n","values":[\#(values)]}]}"#)))
        }
        XCTAssertFalse(try chart("47,45,46,43,40,39").targetClearsStart)
        XCTAssertTrue(try chart("30,33,38,41,44,46").targetClearsStart)
    }

    func testHeadlineSaysHowThingsStand() {
        XCTAssertEqual(AndyHeadline.lines(moving: 2, waiting: 1, alerts: 0).0, "Two things moving.")
        XCTAssertEqual(AndyHeadline.lines(moving: 2, waiting: 1, alerts: 3).1, "One needs you.")
        XCTAssertEqual(AndyHeadline.lines(moving: 0, waiting: 0, alerts: 0).0, "All quiet.")
        XCTAssertEqual(AndyHeadline.lines(moving: 1, waiting: 0, alerts: 2).1, "Two alerts to look at.")
    }

    func testHeSaysWhatHeIsDoingInsteadOfGoingQuiet() {
        let steps = ["Thinking", "Checking the worker log", "Thinking"]
        XCTAssertNil(AndyVoiceRules.narration(steps: steps, said: [], silence: 3))
        XCTAssertEqual(AndyVoiceRules.narration(steps: steps, said: [], silence: 7), "Checking the worker log.")
        XCTAssertNil(AndyVoiceRules.narration(steps: steps, said: ["Checking the worker log."], silence: 7))
        XCTAssertNotNil(AndyVoiceRules.narration(steps: steps, said: ["Checking the worker log."], silence: 21))
        XCTAssertNil(AndyVoiceRules.narration(steps: ["Thinking"], said: [], silence: 7))
    }

    func testTalkingOverAndyInterruptsButHisOwnEchoDoesNot() {
        let saying = "The worker restarted during phase nine and picked the turn back up."
        XCTAssertFalse(AndyVoiceRules.interrupts("the worker restarted during", saying: saying))
        XCTAssertFalse(AndyVoiceRules.interrupts("hmm", saying: saying))
        XCTAssertTrue(AndyVoiceRules.interrupts("what about the other server", saying: saying))
        XCTAssertTrue(AndyVoiceRules.interrupts("wait", saying: saying))
        XCTAssertEqual(AndyVoiceRules.removing("the worker", from: "the worker what about sentry"), "what about sentry")
        XCTAssertTrue(AndyVoiceRules.isStop("Stop."))
        XCTAssertGreaterThan(AndyVoiceRules.pause(after: "check the queue and"), AndyVoiceRules.pause(after: "Check the queue."))
    }

    func testSpeechSkipsWhatIsOnScreen() {
        let spoken = AndyText.spoken("Quicker than last week.\n```stats\n[{\"label\":\"a\",\"value\":\"1\"}]\n```", streaming: false)
        XCTAssertEqual(spoken, "Quicker than last week.")
    }

    func testLinksOpenTheRightPlace() throws {
        let launch = AndyLaunch.shared
        defer { launch.target = nil }
        launch.open(try XCTUnwrap(URL(string: "andy://voice")))
        XCTAssertEqual(launch.target, .voice)
        launch.open(try XCTUnwrap(URL(string: "andy://thread/thr_01")))
        XCTAssertEqual(launch.target, .thread("thr_01"))
        launch.target = nil
        launch.open(try XCTUnwrap(URL(string: "https://example.com/voice")))
        XCTAssertNil(launch.target)
    }

    func testGlanceReadsTheServerSummary() throws {
        let data = Data(#"{"waiting":1,"running":2,"alerts":0,"items":[{"threadId":"thr_1","title":"Release","detail":"Merge it?","state":"waiting","startedAt":"2026-12-30T10:00:00.000Z"}],"updatedAt":"2026-12-30T10:01:00.000Z"}"#.utf8)
        let glance = try XCTUnwrap(AndyGlance.decode(data))
        XCTAssertEqual(glance.waiting, 1)
        XCTAssertEqual(glance.items.first?.title, "Release")
        XCTAssertEqual(glance.headline, "One needs you")
    }

    func testHalfWrittenMarksNeverShow() {
        XCTAssertEqual(AndyLoose.closed("This is **bo"), "This is **bo**")
        XCTAssertEqual(AndyLoose.closed("This is **"), "This is ")
        XCTAssertEqual(AndyLoose.closed("This is **bold*"), "This is **bold**")
        XCTAssertEqual(AndyLoose.closed("This is **bold** and"), "This is **bold** and")
        XCTAssertEqual(AndyLoose.closed("**two "), "**two** ")
        XCTAssertEqual(AndyLoose.closed("Run `npm te"), "Run `npm te`")
        XCTAssertEqual(AndyLoose.closed("See [the pull"), "See the pull")
        XCTAssertEqual(AndyLoose.closed("See [the pull](https://exa"), "See the pull")
        XCTAssertEqual(AndyLoose.closed("See [it](https://a.b)"), "See [it](https://a.b)")
    }

    func testRepliesCatchUpWithoutStalling() {
        XCTAssertEqual(AndyPace.step(waiting: 0), 0)
        XCTAssertEqual(AndyPace.step(waiting: 1), 1)
        var waiting = 400, frames = 0
        while waiting > 0 { waiting -= AndyPace.step(waiting: waiting); frames += 1 }
        XCTAssertLessThan(frames, 45)
    }

    func testMultiPartAskParsesOptionsWithDetailsAndFormatsOneReply() throws {
        let markdown = """
        ```ask
        {"title":"Two quick choices","questions":[{"id":"q1","question":"How should rates show?","detail":"Pick what appears on every button.","options":[{"label":"Full alignment","detail":"Real per-100 rates."},{"label":"Trim old rates"}],"multi":false},{"id":"q2","question":"Where should it appear?","options":["Both screens","Sector detail only"],"multi":true}]}
        ```
        """
        guard case .choice(let choice)? = AndyBlockParser.parse(markdown).first else {
            return XCTFail("Expected multi-part choice block")
        }
        XCTAssertTrue(choice.isMultiPart)
        XCTAssertEqual(choice.headline, "Two quick choices")
        XCTAssertEqual(choice.items.count, 2)
        XCTAssertEqual(choice.items[0].options[0].detail, "Real per-100 rates.")
        let reply = choice.formattedAnswer(["q1": ["Full alignment"], "q2": ["Both screens", "Sector detail only"]])
        XCTAssertEqual(reply, "1. How should rates show?: Full alignment\n2. Where should it appear?: Both screens, Sector detail only")
        let picked = choice.pickedByItem(in: reply)
        XCTAssertEqual(picked["q1"], ["Full alignment"])
        XCTAssertEqual(picked["q2"], ["Both screens", "Sector detail only"])
        XCTAssertEqual(AndyText.plain(markdown), "Two quick choices How should rates show? Where should it appear?")
    }

    func testInvalidMultiPartAskFallsBackToCode() {
        let bad = "```ask\n{\"questions\":[{\"question\":\"Only one?\",\"options\":[\"A\",\"B\"]}]}\n```"
        guard case .code = AndyBlockParser.parse(bad).first else {
            return XCTFail("Single-item questions array must be rejected")
        }
    }
}
