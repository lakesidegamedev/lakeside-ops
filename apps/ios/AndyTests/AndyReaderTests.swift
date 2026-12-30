import XCTest
@testable import Andy

final class AndyReaderTests: XCTestCase {
    private func message(_ role: AndyMessageRole, _ status: AndyMessageStatus, at: Date) -> AndyMessage {
        AndyMessage(id: "m", role: role, text: "Hello.", at: at, status: status)
    }

    func testOnlyNewAnswersAreRead() {
        let since = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(AndyReader.isNew(message(.andy, .final, at: since.addingTimeInterval(5)), since: since))
        XCTAssertTrue(AndyReader.isNew(message(.andy, .streaming, at: since.addingTimeInterval(-600)), since: since))
        XCTAssertFalse(AndyReader.isNew(message(.andy, .final, at: since.addingTimeInterval(-600)), since: since))
        XCTAssertFalse(AndyReader.isNew(message(.owner, .final, at: since.addingTimeInterval(5)), since: since))
    }

    func testTheFirstSentenceStartsAloneAndTheRestAreJoined() {
        let words = ["One.", "Two.", "...", "Three."]
        XCTAssertEqual(AndyReader.pieces("a", words, starting: true).map(\.text), ["One.", "Two. Three."])
        XCTAssertEqual(AndyReader.pieces("a", words, starting: false).map(\.text), ["One. Two. Three."])
        let long = String(repeating: "word ", count: 60)
        XCTAssertEqual(AndyReader.pieces("a", [long, long], starting: false).count, 2)
        XCTAssertTrue(AndyReader.pieces("a", ["-"], starting: true).isEmpty)
    }
}
