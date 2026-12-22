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
    }

    func testPreviewOpensChatActivityAndYou() {
        let app = fixtureApp()
        XCTAssertTrue(app.staticTexts["andy-connection-mode"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-dock-chat"].exists)
        XCTAssertTrue(app.buttons["andy-dock-activity"].exists)
        XCTAssertTrue(app.buttons["andy-dock-settings"].exists)

        app.buttons["andy-dock-activity"].tap()
        XCTAssertTrue(app.staticTexts["andy-run-title-run_running"].waitForExistence(timeout: 5))

        app.buttons["andy-dock-settings"].tap()
        XCTAssertTrue(app.staticTexts["andy-settings-connection"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Preview data. No server is connected."].exists)
    }

    func testApprovingTheVisibleDecisionUpdatesTheCard() {
        let app = fixtureApp()
        theApproveButton(in: app).tap()
        let status = app.staticTexts["andy-approval-status"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        let approved = NSPredicate(format: "label == %@", "Approved")
        expectation(for: approved, evaluatedWith: status)
        waitForExpectations(timeout: 5)
    }

    func testSendingInAFreeConversationShowsTheReply() {
        let app = fixtureApp()
        XCTAssertTrue(app.buttons["andy-threads"].waitForExistence(timeout: 5))
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-thread-thr_brief"].waitForExistence(timeout: 5))
        app.buttons["andy-thread-thr_brief"].tap()

        let composer = app.descendants(matching: .any).matching(identifier: "andy-composer").firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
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
}
