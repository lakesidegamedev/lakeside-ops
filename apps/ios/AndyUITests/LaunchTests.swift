import XCTest

final class LaunchTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func fixtureApp() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--uitest-fixtures"]
        app.launch()
        return app
    }

    func testConnectScreenAppearsWithoutASession() {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.staticTexts["andy-connect-title"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textFields["andy-server"].exists)
        XCTAssertTrue(app.textFields["andy-pairing-code"].exists)
        XCTAssertTrue(app.buttons["andy-connect"].exists)
        attach("connect", app: app)
    }

    func testPreviewOpensChatActivityAndYou() {
        let app = fixtureApp()
        XCTAssertTrue(app.staticTexts["andy-connection-mode"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-dock-chat"].exists)
        XCTAssertTrue(app.buttons["andy-dock-desktop"].exists)
        XCTAssertTrue(app.buttons["andy-dock-activity"].exists)
        XCTAssertTrue(app.buttons["andy-dock-settings"].exists)

        app.buttons["andy-dock-desktop"].tap()
        XCTAssertTrue(app.staticTexts["andy-desktop-title"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Andy's Live Desktop"].exists)

        app.buttons["andy-dock-activity"].tap()
        XCTAssertTrue(app.staticTexts["andy-run-title-run_running"].waitForExistence(timeout: 5))

        app.buttons["andy-dock-settings"].tap()
        XCTAssertTrue(app.staticTexts["andy-settings-connection"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Preview data. No server is connected."].exists)
    }

    func testFixturesExposeSmartAlerts() {
        let app = fixtureApp()
        let chip = app.buttons["andy-alert-chip"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        chip.tap()
        XCTAssertTrue(app.staticTexts["New Sentry group: Checkout timeout"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-alert-ask"].exists)
    }

    func testCapturePreviewScreens() {
        let app = fixtureApp()
        XCTAssertTrue(app.staticTexts["andy-connection-mode"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-copy-msg"].exists)
        XCTAssertTrue(app.buttons["andy-chat-subthread-thr_worker_sub"].exists)
        attach("chat", app: app)

        XCTAssertTrue(app.buttons["andy-slash-button"].exists)
        app.buttons["andy-slash-button"].tap()
        XCTAssertTrue(app.buttons["andy-slash-goal"].waitForExistence(timeout: 5))
        attach("slash-palette", app: app)
        app.buttons["andy-slash-button"].tap()

        XCTAssertTrue(app.buttons["andy-threads"].exists)
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-thread-thr_turn"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-thread-thr_worker_sub"].exists)
        attach("sidebar", app: app)
        app.buttons["andy-thread-thr_turn"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["andy-working"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["andy-goal-banner"].waitForExistence(timeout: 5))
        attach("chat-working", app: app)

        XCTAssertTrue(app.buttons["andy-alert-chip"].exists)
        app.buttons["andy-alert-chip"].tap()
        XCTAssertTrue(app.staticTexts["New Sentry group: Checkout timeout"].waitForExistence(timeout: 5))
        attach("alerts", app: app)
        app.buttons["Done"].firstMatch.tap()

        XCTAssertTrue(app.buttons["andy-dock-desktop"].waitForExistence(timeout: 5))
        app.buttons["andy-dock-desktop"].tap()
        XCTAssertTrue(app.staticTexts["andy-desktop-title"].waitForExistence(timeout: 5))
        attach("desktop", app: app)

        XCTAssertTrue(app.buttons["andy-dock-activity"].waitForExistence(timeout: 5))
        app.buttons["andy-dock-activity"].tap()
        XCTAssertTrue(app.staticTexts["andy-run-title-run_running"].waitForExistence(timeout: 5))
        attach("activity", app: app)

        app.buttons["andy-dock-settings"].tap()
        XCTAssertTrue(app.staticTexts["andy-settings-connection"].waitForExistence(timeout: 5))
        attach("settings", app: app)
    }

    func testApprovingTheVisibleDecisionProducesTheReply() {
        let app = fixtureApp()
        theApproveButton(in: app).tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Approved. I will carry out that exact step")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
    }

    func testSendingInAFreeConversationShowsTheReply() {
        let app = fixtureApp()
        XCTAssertTrue(app.buttons["andy-threads"].waitForExistence(timeout: 5))
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-thread-thr_brief"].waitForExistence(timeout: 5))
        app.buttons["andy-thread-thr_brief"].tap()

        let composer = app.textFields["andy-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: composer)
        waitForExpectations(timeout: 5)
        composer.tap()
        composer.typeText("What changed?")
        app.buttons["andy-send"].tap()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "I checked the current state")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
    }

    private func theApproveButton(in app: XCUIApplication) -> XCUIElement {
        let button = app.buttons["andy-approval-approve"]
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        return button
    }

    private func attach(_ name: String, app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
