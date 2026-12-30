import XCTest

final class MotionTests: XCTestCase {
    private func any(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func fixtures() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--uitest-fixtures", "-andy-look", "dark"]
        app.launch()
        XCTAssertTrue(any("andy-home", in: app).waitForExistence(timeout: 10))
        return app
    }

    private func drag(_ app: XCUIApplication, from start: CGVector, to end: CGVector) {
        app.coordinate(withNormalizedOffset: start).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: end))
    }

    private func openPanel(_ app: XCUIApplication) {
        app.buttons["andy-threads"].tap()
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForExistence(timeout: 5))
    }

    private func openChat(_ app: XCUIApplication) {
        openPanel(app)
        any("andy-thread-thr_brief", in: app).tap()
        XCTAssertTrue(app.buttons["andy-thread-menu"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForNonExistence(timeout: 5))
    }

    private func waitUntilMarked(_ tab: String, in app: XCUIApplication) {
        expectation(for: NSPredicate(format: "value == %@", "Marked"), evaluatedWith: app.buttons[tab])
        waitForExpectations(timeout: 5)
    }

    func testDraggingFromTheLeftOpensThePanel() {
        let app = fixtures()
        XCTAssertFalse(app.buttons["andy-threads-close"].exists)
        drag(app, from: CGVector(dx: 0.2, dy: 0.3), to: CGVector(dx: 0.85, dy: 0.31))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForExistence(timeout: 5))
        any("andy-thread-thr_brief", in: app).tap()
        XCTAssertTrue(app.buttons["andy-thread-menu"].waitForExistence(timeout: 5))
        drag(app, from: CGVector(dx: 0.02, dy: 0.5), to: CGVector(dx: 0.8, dy: 0.5))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForExistence(timeout: 5))
    }

    func testDraggingBackClosesThePanel() {
        let app = fixtures()
        openPanel(app)
        drag(app, from: CGVector(dx: 0.97, dy: 0.5), to: CGVector(dx: 0.2, dy: 0.5))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(any("andy-home", in: app).waitForExistence(timeout: 5))
        openPanel(app)
        let title = app.staticTexts["Threads"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        title.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.1)))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForNonExistence(timeout: 5))
    }

    func testScrollingAConversationNeverOpensThePanel() {
        let app = fixtures()
        openChat(app)
        app.swipeDown()
        drag(app, from: CGVector(dx: 0.1, dy: 0.35), to: CGVector(dx: 0.22, dy: 0.7))
        drag(app, from: CGVector(dx: 0.1, dy: 0.7), to: CGVector(dx: 0.2, dy: 0.3))
        XCTAssertFalse(app.buttons["andy-threads-close"].waitForExistence(timeout: 1))
        // A leftward drag has nothing to pull in.
        drag(app, from: CGVector(dx: 0.9, dy: 0.5), to: CGVector(dx: 0.2, dy: 0.5))
        XCTAssertFalse(app.buttons["andy-threads-close"].waitForExistence(timeout: 1))
    }

    func testPagesStillSlideInsideThePanel() {
        let app = fixtures()
        openPanel(app)
        drag(app, from: CGVector(dx: 0.7, dy: 0.6), to: CGVector(dx: 0.05, dy: 0.6))
        waitUntilMarked("andy-tab-dashboard", in: app)
        XCTAssertTrue(app.buttons["andy-threads-close"].exists)
        drag(app, from: CGVector(dx: 0.2, dy: 0.6), to: CGVector(dx: 0.95, dy: 0.6))
        waitUntilMarked("andy-tab-chats", in: app)
        XCTAssertTrue(app.buttons["andy-threads-close"].exists)
        app.buttons["andy-tab-dashboard"].tap()
        waitUntilMarked("andy-tab-dashboard", in: app)
        // The dashboard is the last page, so the next drag goes on to the conversation.
        drag(app, from: CGVector(dx: 0.7, dy: 0.6), to: CGVector(dx: 0.05, dy: 0.6))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForNonExistence(timeout: 5))
    }

    /// Runs with every animation on, for the recording that is watched by eye.
    func testEverythingMoving() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--uitest-fixtures", "--moving", "-andy-look", "dark"]
        app.launch()
        let composer = any("andy-composer", in: app)
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        composer.tap()
        composer.typeText("Rework how banks lend from end to end")
        app.buttons["andy-send"].tap()
        sleep(7)
        app.buttons["andy-threads"].tap()
        sleep(1)
        app.buttons["andy-tab-dashboard"].tap()
        sleep(3)
        any("andy-widget-wid_players", in: app).press(forDuration: 0.7, thenDragTo: any("andy-widget-wid_turns", in: app))
        sleep(2)
        app.buttons["andy-tab-chats"].tap()
        sleep(1)
        drag(app, from: CGVector(dx: 0.97, dy: 0.5), to: CGVector(dx: 0.1, dy: 0.5))
        sleep(1)
        drag(app, from: CGVector(dx: 0.02, dy: 0.5), to: CGVector(dx: 0.8, dy: 0.5))
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForExistence(timeout: 5))
        any("andy-thread-thr_brief", in: app).tap()
        sleep(2)
        XCTAssertTrue(app.buttons["andy-threads-close"].waitForNonExistence(timeout: 5))
    }
}
