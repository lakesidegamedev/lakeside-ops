import XCTest

final class MotionTests: XCTestCase {
    private func any(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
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
    }
}
