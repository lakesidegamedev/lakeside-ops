import XCTest
@testable import Andy

@MainActor
final class Andy45UpgradeTests: XCTestCase {
    func testDraftsPersistClearAndIsolateNilDefaults() {
        let suiteName = "net.lakesidegames.andy.tests.drafts.\(UUID().uuidString)"
        let suite = UserDefaults(suiteName: suiteName)!
        defer { suite.removePersistentDomain(forName: suiteName) }

        let writer = AndyDrafts(defaults: suite)
        writer[nil] = "Home draft"
        writer["thr_1"] = "Thread one draft"
        writer["thr_pending_99"] = "Transient draft"
        writer.flush()

        let reader = AndyDrafts(defaults: suite)
        XCTAssertEqual(reader[nil], "Home draft")
        XCTAssertEqual(reader["thr_1"], "Thread one draft")
        XCTAssertEqual(reader["thr_pending_99"], "")

        let isolated = AndyDrafts(defaults: nil)
        XCTAssertEqual(isolated[nil], "")
        isolated["thr_2"] = "Only in memory"
        isolated.flush()
        XCTAssertEqual(AndyDrafts(defaults: suite)["thr_2"], "")

        reader.clear()
        XCTAssertEqual(AndyDrafts(defaults: suite)[nil], "")
        XCTAssertEqual(AndyDrafts(defaults: suite)["thr_1"], "")
    }

    func testPacerFeedsIncrementallyAndResetsOnDivergence() async {
        let pacer = AndyPacer("Hello", streaming: true)
        pacer.feed("Hello world!")
        for _ in 0..<40 where pacer.shown != "Hello world!" {
            try? await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(pacer.shown, "Hello world!")

        pacer.feed("Replacement text")
        XCTAssertEqual(pacer.shown, "Replacement text")
    }

    func testFacesClearRemovesCachedInlineDrawings() {
        let faces = AndyFaces.shared
        faces.clear()
        let person = AndyName(kind: .player, key: "p_test", name: "Alex Example")
        let first = faces.inline(person, height: 20)
        XCTAssertGreaterThan(first.size.width, 0)
        faces.clear()
        let second = faces.inline(person, height: 20)
        XCTAssertGreaterThan(second.size.width, 0)
    }

    func testOutboxFileSaveAsyncAndSettle() {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("andy-outbox-\(UUID().uuidString)")
        let file = AndyOutboxFile(url: dir.appendingPathComponent("outbox.json"))
        defer { try? FileManager.default.removeItem(at: dir) }

        var box = AndyOutbox()
        box.add(AndyOutgoing(id: "out_1", threadID: "thr_1", text: "Async hello", at: Date()))
        file.saveAsync(box)
        AndyOutboxFile.settle()
        XCTAssertEqual(file.load(), box)

        file.clearAsync()
        AndyOutboxFile.settle()
        XCTAssertTrue(file.load().isEmpty)
    }
}
