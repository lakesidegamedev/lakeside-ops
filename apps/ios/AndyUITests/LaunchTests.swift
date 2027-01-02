import XCTest

final class LaunchTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func fixtureApp(light: Bool = false, extra: [String] = [], opens: String = "andy-home") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--uitest-fixtures", "-andy-look", light ? "light" : "dark", "-andy-speak-replies", "NO"] + extra
        app.launch()
        XCTAssertTrue(any(opens, in: app).waitForExistence(timeout: 10))
        return app
    }

    private func any(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func open(_ thread: String, in app: XCUIApplication) {
        app.buttons["andy-threads"].tap()
        let row = any("andy-thread-\(thread)", in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(any("andy-composer", in: app).waitForExistence(timeout: 5))
    }

    func testConnectScreenAppearsWithoutASession() {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.staticTexts["andy-connect-title"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.textFields["andy-server"].exists)
        XCTAssertTrue(app.textFields["andy-pairing-code"].exists)
        XCTAssertTrue(app.buttons["andy-connect"].exists)
        attach("connect", app: app)
    }

    func testHomeShowsWhatNeedsTheOwnerAndOpensIt() {
        let app = fixtureApp()
        attach("home", app: app)
        XCTAssertTrue(any("andy-home-run-run_running", in: app).exists)
        XCTAssertTrue(app.buttons["andy-alert-chip"].exists)
        any("andy-home-approval-apr_release", in: app).tap()
        XCTAssertTrue(app.buttons["andy-approval-approve"].waitForExistence(timeout: 5))
        attach("approval", app: app)
    }

    func testReviewOpensAnApprovalWhoseChatIsNotInTheList() {
        let app = fixtureApp(extra: ["--studio-approval"])
        any("andy-home-approval-apr_ext_release", in: app).tap()
        let approve = app.buttons["andy-approval-approve"]
        XCTAssertTrue(approve.waitForExistence(timeout: 5))
        attach("studio-approval", app: app)
        approve.tap()
        XCTAssertTrue(app.staticTexts["andy-approval-status"].waitForExistence(timeout: 5))
        attach("studio-approval-settled", app: app)
        app.buttons["andy-sheet-done"].tap()
        XCTAssertTrue(app.buttons["andy-threads"].waitForExistence(timeout: 5))
    }

    func testThreadsActivityAndSettings() {
        let app = fixtureApp()
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(any("andy-thread-thr_turn", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(any("andy-thread-thr_worker_sub", in: app).exists)
        attach("threads", app: app)
        app.buttons["andy-open-activity"].tap()
        XCTAssertTrue(app.staticTexts["andy-run-title-run_running"].waitForExistence(timeout: 5))
        attach("activity", app: app)
        app.buttons["andy-sheet-done"].tap()
        XCTAssertTrue(app.buttons["andy-threads"].waitForExistence(timeout: 5))
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-open-settings"].waitForExistence(timeout: 5))
        app.buttons["andy-open-settings"].tap()
        XCTAssertTrue(app.staticTexts["andy-settings-connection"].waitForExistence(timeout: 5))
        // Usage has a screen of its own; plans, requests and people stay on the server.
        XCTAssertTrue(app.buttons["andy-open-usage"].exists)
        for section in ["plans", "requests", "people"] { XCTAssertFalse(app.staticTexts["andy-settings-\(section)"].exists, section) }
        XCTAssertTrue(app.staticTexts["Preview data. No server is connected."].exists)
        attach("settings", app: app)
    }

    func testAlertsAreOneTapFromHome() {
        let app = fixtureApp()
        app.buttons["andy-alert-chip"].tap()
        XCTAssertTrue(app.staticTexts["New Sentry group: Checkout timeout"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-alert-ask"].firstMatch.exists)
        attach("alerts", app: app)
        app.buttons["andy-alerts-clear"].tap()
        XCTAssertTrue(app.buttons["Clear alerts"].waitForExistence(timeout: 5))
        app.buttons["Clear alerts"].tap()
        XCTAssertTrue(app.staticTexts["andy-alerts-empty"].waitForExistence(timeout: 5))
    }

    func testChartFiguresAndChoice() {
        let app = fixtureApp()
        open("thr_brief", in: app)
        XCTAssertTrue(any("andy-choice", in: app).waitForExistence(timeout: 5))
        attach("chart", app: app)
        app.buttons["Review the release"].tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "I checked the current state")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 6))
        app.scrollViews.firstMatch.swipeDown()
        // The chat once stopped answering after a scroll. Screenshots or not, it has to answer here.
        XCTAssertTrue(app.buttons["andy-tools"].waitForExistence(timeout: 5))
        attach("choice-answered", app: app)
    }

    func testRepliesAreReadAloudUntilStopped() {
        let app = fixtureApp()
        open("thr_brief", in: app)
        XCTAssertTrue(any("andy-choice", in: app).waitForExistence(timeout: 5))
        let stop = app.buttons["andy-read-stop"]
        // What was already there is not read, only what comes next.
        app.buttons["andy-tools"].tap()
        let speak = app.switches["andy-tool-speak"].firstMatch
        XCTAssertTrue(speak.waitForExistence(timeout: 5))
        speak.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        expectation(for: NSPredicate(format: "value == %@", "1"), evaluatedWith: speak)
        waitForExpectations(timeout: 5)
        attach("speak-replies", app: app)
        app.buttons["andy-tools"].tap()
        // The chat moves back down as the panel closes, and a tap on the way there lands beside the button.
        XCTAssertTrue(speak.waitForNonExistence(timeout: 5))
        sleep(1)
        XCTAssertFalse(stop.exists)
        app.buttons["Review the release"].tap()
        XCTAssertTrue(stop.waitForExistence(timeout: 10))
        attach("reading-aloud", app: app)
        stop.tap()
        XCTAssertTrue(stop.waitForNonExistence(timeout: 5))
    }

    func testALongChatScrollsBackAndStillAnswers() {
        let app = fixtureApp(extra: ["--long-chat"])
        open("thr_brief", in: app)
        XCTAssertTrue(any("andy-choice", in: app).waitForExistence(timeout: 5))
        let chat = app.scrollViews.firstMatch
        for _ in 0..<3 { chat.swipeDown(velocity: .fast) }
        XCTAssertTrue(app.buttons["Latest"].waitForExistence(timeout: 5))
        let earlier = app.buttons["andy-earlier"]
        for _ in 0..<25 where !earlier.isHittable { chat.swipeDown(velocity: .fast) }
        XCTAssertTrue(earlier.isHittable)
        earlier.tap()
        // More of the past is above, and what was on top is still in view.
        func asked(_ number: Int) -> XCUIElement {
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: Question \(number)")).firstMatch
        }
        XCTAssertTrue(asked(42).waitForExistence(timeout: 5))
        XCTAssertTrue(asked(82).isHittable)
        // Near the edge of the circle, where a thumb lands as often as on the arrow.
        app.buttons["Latest"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 13, dy: 0)).tap()
        XCTAssertTrue(app.buttons["Latest"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-tools"].isHittable)
        let choice = any("andy-choice", in: app).frame
        XCTAssertGreaterThan(choice.maxY, 0)
        XCTAssertLessThan(choice.minY, any("andy-composer", in: app).frame.minY)
    }

    func testWorkingThreadWithToolsDesktopAndSteering() {
        let app = fixtureApp()
        open("thr_turn", in: app)
        XCTAssertTrue(any("andy-working", in: app).waitForExistence(timeout: 5))
        XCTAssertFalse(any("andy-goal-banner", in: app).exists)
        app.buttons["andy-thread-menu"].tap()
        XCTAssertTrue(app.buttons["andy-menu-goal"].waitForExistence(timeout: 5))
        app.buttons["andy-menu-goal"].tap()
        XCTAssertTrue(any("andy-goal-banner", in: app).waitForExistence(timeout: 5))
        attach("goal", app: app)
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(any("andy-goal-banner", in: app).waitForNonExistence(timeout: 5))
        attach("thinking", app: app)
        app.buttons["andy-tools"].tap()
        XCTAssertTrue(app.buttons["andy-tool-desktop"].waitForExistence(timeout: 5))
        XCTAssertTrue(any("andy-tool-full-access", in: app).exists)
        attach("tools", app: app)
        app.buttons["andy-tool-desktop"].tap()
        XCTAssertTrue(app.buttons["andy-desktop-take-over"].waitForExistence(timeout: 5))
        let composer = any("andy-composer", in: app)
        composer.tap()
        composer.typeText("Check phase nine")
        XCTAssertTrue(app.buttons["andy-queue"].waitForExistence(timeout: 5))
        app.buttons["andy-queue"].tap()
        XCTAssertTrue(any("andy-queued", in: app).waitForExistence(timeout: 5))
        attach("desktop-inline", app: app)
        app.swipeDown()
        app.buttons["andy-desktop-take-over"].tap()
        XCTAssertTrue(app.staticTexts["andy-desktop-title"].waitForExistence(timeout: 5))
        attach("desktop-control", app: app)
        app.buttons["andy-desktop-close"].tap()
        XCTAssertTrue(app.buttons["andy-tools"].waitForExistence(timeout: 5))
    }

    func testPickingAModel() {
        let app = fixtureApp()
        app.buttons["andy-tools"].tap()
        XCTAssertTrue(app.buttons["andy-tool-model"].waitForExistence(timeout: 5))
        app.buttons["andy-tool-model"].tap()
        let model = app.buttons["andy-model-opencode-go/grok-4.7"]
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        attach("models", app: app)
        model.tap()
        XCTAssertTrue(app.buttons["andy-tool-model"].waitForExistence(timeout: 5))
    }

    func testChangingTheModelInsideAConversation() {
        let app = fixtureApp()
        open("thr_brief", in: app)
        XCTAssertFalse(app.buttons["Latest"].exists)
        XCTAssertTrue(app.buttons["andy-chat-approval"].exists)
        app.buttons["andy-effort-pill"].tap()
        XCTAssertTrue(app.buttons["andy-effort-high"].waitForExistence(timeout: 5))
        attach("effort", app: app)
        app.buttons["andy-effort-model"].tap()
        let model = app.buttons["andy-model-opencode-go/grok-4.7"]
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        model.tap()
        app.buttons["andy-sheet-done"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Grok 4.7"].firstMatch.waitForExistence(timeout: 5))
        attach("model-in-chat", app: app)
        app.buttons["andy-thread-menu"].tap()
        XCTAssertTrue(app.buttons["andy-menu-model"].waitForExistence(timeout: 5))
        attach("chat-menu", app: app)
    }

    func testTheNewestWordsStayInViewWhileTyping() {
        let app = fixtureApp()
        open("thr_brief", in: app)
        let last = app.buttons["Go through tickets"]
        XCTAssertTrue(last.waitForExistence(timeout: 5))
        let composer = any("andy-composer", in: app)
        composer.tap()
        composer.typeText("One line that is long enough to wrap the box, then wrap it once more so it grows")
        attach("typing", app: app)
        XCTAssertLessThan(last.frame.maxY, composer.frame.minY)
        XCTAssertFalse(app.buttons["Latest"].exists)
    }

    func testTheDownArrowLeavesOnceYouAreAtTheEnd() {
        let app = fixtureApp()
        open("thr_brief", in: app)
        XCTAssertTrue(app.buttons["Go through tickets"].waitForExistence(timeout: 5))
        let latest = app.buttons["Latest"]
        for _ in 0..<3 where !latest.exists { app.swipeDown() }
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        XCTAssertFalse(any("andy-next", in: app).exists)
        XCTAssertLessThan(latest.frame.maxY, any("andy-composer", in: app).frame.minY)
        attach("reading-further-up", app: app)
        for _ in 0..<6 where latest.exists { app.swipeUp(velocity: .fast) }
        XCTAssertTrue(latest.waitForNonExistence(timeout: 5))
        attach("at-the-end", app: app)
    }

    func testCommandsFilterAsYouType() {
        let app = fixtureApp()
        let composer = any("andy-composer", in: app)
        composer.tap()
        composer.typeText("/go")
        XCTAssertTrue(app.buttons["andy-slash-goal"].waitForExistence(timeout: 5))
        attach("commands", app: app)
    }

    func testVoiceOpensDocksAndEnds() {
        let app = fixtureApp()
        app.buttons["andy-mic"].tap()
        XCTAssertTrue(any("andy-voice-state", in: app).waitForExistence(timeout: 5))
        attach("voice", app: app)
        app.buttons["andy-voice-dock"].tap()
        XCTAssertTrue(app.buttons["End voice"].waitForExistence(timeout: 5))
        attach("voice-docked", app: app)
        app.buttons["End voice"].tap()
        XCTAssertTrue(app.buttons["andy-mic"].waitForExistence(timeout: 5))
    }

    func testAMessageForAPlayerIsSentByATap() {
        let app = fixtureApp()
        let composer = any("andy-composer", in: app)
        composer.tap()
        composer.typeText("Can they delete the account now?")
        app.buttons["andy-send"].tap()
        let send = app.buttons["andy-note-send"]
        XCTAssertTrue(send.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Check nobody else is stuck"].waitForExistence(timeout: 5))
        attach("player-note", app: app)
        send.tap()
        XCTAssertTrue(any("andy-note", in: app).staticTexts["Sent"].waitForExistence(timeout: 5))
        attach("player-note-sent", app: app)
    }

    func testNamesInAReplyOpenTheirCard() {
        for light in [false, true] {
            let app = fixtureApp(light: light)
            let composer = any("andy-composer", in: app)
            composer.tap()
            composer.typeText("Any alt rings right now?")
            app.buttons["andy-send"].tap()
            let person = app.buttons["andy-person-p1"]
            XCTAssertTrue(person.waitForExistence(timeout: 8))
            XCTAssertTrue(any("andy-next", in: app).exists)
            attach(light ? "light-people" : "people", app: app)
            person.tap()
            XCTAssertTrue(app.buttons["andy-name-open"].waitForExistence(timeout: 5))
            attach(light ? "light-person" : "person", app: app)
            app.terminate()
        }
    }

    func testLightLook() throws {
        try XCTSkipUnless(screens, "Only takes screenshots")
        let app = fixtureApp(light: true)
        attach("light-home", app: app)
        open("thr_brief", in: app)
        attach("light-chart", app: app)
        open("thr_release", in: app)
        attach("light-approval", app: app)
    }

    func testApprovingTheVisibleDecisionProducesTheReply() {
        let app = fixtureApp()
        any("andy-home-approval-apr_release", in: app).tap()
        let button = app.buttons["andy-approval-approve"]
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        if !button.isHittable { app.swipeUp() }
        button.tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Approved. I will carry out that exact step")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
    }

    func testTheFirstMessageFromHomeStartsAConversation() {
        let app = fixtureApp()
        let composer = any("andy-composer", in: app)
        composer.tap()
        composer.typeText("What changed?")
        app.buttons["andy-send"].tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "I checked the current state")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["andy-new-chat"].exists)
    }

    func testAnOfferInTheMainChatBecomesItsOwnThread() {
        let app = fixtureApp(extra: ["--main-chat"])
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-main-chat"].waitForExistence(timeout: 5))
        app.buttons["andy-main-chat"].tap()
        XCTAssertTrue(app.buttons["andy-offer-start"].waitForExistence(timeout: 5))
        attach("offer", app: app)
        app.buttons["andy-offer-start"].tap()
        let live = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "andy-side-")).firstMatch
        XCTAssertTrue(live.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["andy-offer-start"].exists)
        live.tap()
        XCTAssertTrue(app.buttons["andy-thread-menu"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-rail-thr_main"].waitForExistence(timeout: 5))
    }

    func testTheMainChatCarriesHisDesk() {
        let app = fixtureApp(extra: ["--main-chat", "--desk"])
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-main-chat"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-main-chat"].label.contains("working"))
        attach("main-tile", app: app)
        app.buttons["andy-main-chat"].tap()
        let desk = app.buttons["andy-desk"]
        XCTAssertTrue(desk.waitForExistence(timeout: 5))
        attach("desk-folded", app: app)
        desk.tap()
        // Something lying ready has a No of its own, so the words say which question this is.
        let answer = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label == %@", "andy-desk-answer-1", "That day's rate")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-desk-job-thr_turn"].exists)
        XCTAssertTrue(app.buttons["andy-desk-ask-thr_pages"].exists)
        attach("desk-open", app: app)
        app.buttons["andy-desk-archive-thr_ring"].tap()
        XCTAssertTrue(app.buttons["andy-desk-archive-thr_ring"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-desk-tell-thr_deploy"].exists)
        let night = app.switches["andy-desk-night"]
        XCTAssertTrue(night.isHittable, "the switches stay above the message box")
        night.switches.firstMatch.tap()
        let on = expectation(for: NSPredicate(format: "value == %@", "1"), evaluatedWith: night)
        wait(for: [on], timeout: 5)
        let ultra = app.switches["andy-desk-ultra"]
        ultra.switches.firstMatch.tap()
        wait(for: [expectation(for: NSPredicate(format: "value == %@", "1"), evaluatedWith: ultra)], timeout: 5)
        attach("desk-night", app: app)
        app.buttons["andy-desk-close-thr_pages"].tap()
        XCTAssertTrue(app.buttons["andy-desk-ask-thr_pages"].waitForNonExistence(timeout: 5))
        answer.tap()
        XCTAssertTrue(answer.waitForNonExistence(timeout: 5))
        // What he offers is a row that can wait.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.86)).tap()
        XCTAssertTrue(app.buttons["andy-desk-job-thr_turn"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-offer-later"].waitForExistence(timeout: 5))
        app.buttons["andy-offer-later"].tap()
        XCTAssertTrue(app.buttons["andy-offer-later"].waitForNonExistence(timeout: 5))
        app.buttons["andy-offer-start"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "andy-side-")).firstMatch.waitForExistence(timeout: 5))
        attach("desk-started", app: app)
    }

    func testAWatchedFixShowsWhatHappensNext() {
        let app = fixtureApp(extra: ["--watching", "--low-plan"])
        open("thr_brief", in: app)
        XCTAssertTrue(app.buttons["andy-watch-wch_checks"].waitForExistence(timeout: 5))
        // Two alerts about the same plan are one quiet line, and a tap puts it away.
        let plan = app.buttons["andy-plan-line"]
        XCTAssertTrue(plan.label.hasPrefix("Ollama is nearly used up until"))
        attach("quiet-chat", app: app)
        plan.tap()
        XCTAssertTrue(plan.waitForNonExistence(timeout: 5))
        // One line until it is opened.
        app.buttons["andy-watch-wch_checks"].tap()
        XCTAssertEqual(any("andy-watch-step-checks", in: app).value as? String, "Now")
        XCTAssertEqual(any("andy-watch-step-ready", in: app).value as? String, "Not yet")
        XCTAssertTrue(any("andy-watch-line-wch_checks", in: app).label.contains("ask you to promote"))
        XCTAssertFalse(app.buttons["andy-watch-review-wch_checks"].exists)
        attach("watching", app: app)
    }

    func testAWatchInASideThreadShowsInTheMainChatAndOpensTheApproval() {
        let app = fixtureApp(extra: ["--main-chat", "--watching", "--studio-approval"])
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-main-chat"].waitForExistence(timeout: 5))
        app.buttons["andy-main-chat"].tap()
        let review = app.buttons["andy-watch-review-wch_ready"]
        XCTAssertTrue(review.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["andy-watch-wch_checks"].exists)
        attach("watch-ready", app: app)
        review.tap()
        XCTAssertTrue(app.buttons["andy-approval-approve"].waitForExistence(timeout: 5))
    }

    func testWorkboardShowsWhereDecisionsAreAndSharesThreads() {
        let app = fixtureApp()
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-tab-board"].waitForExistence(timeout: 5))
        app.buttons["andy-tab-board"].tap()
        XCTAssertTrue(app.buttons["andy-board-share"].waitForExistence(timeout: 5))
        XCTAssertTrue(any("andy-places", in: app).exists)
        attach("workboard", app: app)
        app.buttons["andy-board-share"].tap()
        XCTAssertTrue(app.buttons["andy-pick-usr_sam"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-pick-usr_sam"].isSelected)
        attach("workboard-people", app: app)
        app.buttons["andy-people-done"].tap()
        let shared = app.buttons["andy-shared-bth_plan"]
        XCTAssertTrue(shared.waitForExistence(timeout: 5))
        for _ in 0..<4 where !shared.isHittable { app.swipeUp() }
        shared.tap()
        XCTAssertTrue(any("andy-post-p3", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(any("andy-shared-words", in: app).exists)
        attach("workboard-thread", app: app)
    }

    func testOtherPeopleGetOnlyTheWorkboard() {
        let app = fixtureApp(extra: ["--board-only"], opens: "andy-board")
        XCTAssertTrue(any("andy-board", in: app).waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["andy-threads"].exists)
        XCTAssertFalse(app.buttons["andy-send"].exists)
        attach("workboard-only", app: app)
    }

    func testACreatorSeesNoneOfTheStudiosControls() {
        let app = fixtureApp(extra: ["--creator"])
        XCTAssertTrue(app.buttons["andy-send"].exists || app.buttons["andy-tools"].exists)
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-tab-chats"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["andy-tab-dashboard"].exists)
        attach("creator-chats", app: app)
        open("thr_brief", in: app)
        app.buttons["andy-tools"].tap()
        XCTAssertTrue(app.buttons["andy-tool-effort"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-tool-photos"].exists)
        for name in ["andy-tool-desktop", "andy-tool-goal", "andy-tool-model", "andy-tool-full-access", "andy-slash-button"] {
            XCTAssertFalse(any(name, in: app).exists, name)
        }
        attach("creator-tools", app: app)
        app.buttons["andy-tool-effort"].tap()
        XCTAssertTrue(app.buttons["andy-effort-high"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["andy-effort-model"].exists)
        attach("creator-effort", app: app)
    }

    func testDashboardHoldsWidgetsAndChoosingEffortSticks() {
        let app = fixtureApp()
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-tab-dashboard"].waitForExistence(timeout: 5))
        app.buttons["andy-tab-dashboard"].tap()
        let marked = NSPredicate(format: "value == %@", "Marked")
        expectation(for: marked, evaluatedWith: app.buttons["andy-tab-dashboard"])
        waitForExpectations(timeout: 5)
        XCTAssertNotEqual(app.buttons["andy-tab-chats"].value as? String, "Marked")
        XCTAssertTrue(any("andy-widget-wid_turns", in: app).waitForExistence(timeout: 5))
        attach("dashboard", app: app)
        any("andy-widget-wid_players", in: app).tap()
        XCTAssertTrue(app.buttons["andy-send"].waitForExistence(timeout: 5))
        open("thr_turn", in: app)
        attach("effort-high", app: app)
        XCTAssertEqual(app.buttons["andy-effort-pill"].value as? String, "High")
        open("thr_brief", in: app)
        app.buttons["andy-effort-pill"].tap()
        XCTAssertTrue(app.buttons["andy-effort-max"].waitForExistence(timeout: 5))
        app.buttons["andy-effort-max"].tap()
        XCTAssertTrue(app.buttons["andy-tools"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["andy-effort-pill"].value as? String, "Max")
    }

    func testTheReconnectingNoteCanBeDismissed() {
        let app = fixtureApp(extra: ["--offline"])
        let close = app.buttons["andy-offline-dismiss"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        attach("offline", app: app)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
    }

    /// Screenshots are for looking at by eye, so a normal run skips them.
    private var screens: Bool { ProcessInfo.processInfo.environment["ANDY_SCREENS"] == "1" }

    private func attach(_ name: String, app: XCUIApplication) {
        guard screens else { return }
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
