import XCTest
@testable import Andy

@MainActor
final class AndyStoreTests: XCTestCase {
    private func fixtures() -> AndyStore {
        let store = AndyStore(fixtures: true)
        store.simulateLatency = false
        return store
    }

    func testFixturesOpenTheReleaseDecision() {
        let store = fixtures()
        XCTAssertTrue(store.connected)
        XCTAssertEqual(store.selectedThreadID, "thr_release")
        XCTAssertEqual(store.currentMessages.count, 2)
        XCTAssertEqual(store.needsYouCount, 1)
        XCTAssertEqual(store.runningCount, 1)
        XCTAssertEqual(store.filteredRuns(.needsYou).map(\.id), ["run_waiting"])
        XCTAssertEqual(store.connection?.isPreview, true)
    }

    func testSendingInAFreeThreadFinishesWithAnAndyReply() async {
        let store = fixtures()
        store.openThread("thr_brief")
        await store.send("What changed?")
        XCTAssertEqual(store.currentMessages.count, 4)
        XCTAssertNil(store.currentRun)
        let last = store.currentMessages.last
        XCTAssertEqual(last?.role, .andy)
        XCTAssertEqual(last?.status, .final)
        XCTAssertTrue(last?.text.contains("I checked the current state") == true)
        XCTAssertEqual(store.runs.first?.status, .done)
    }

    func testMessageIsBlockedWhileAThreadHasAnActiveRun() async {
        let store = fixtures()
        await store.send("One more thing")
        XCTAssertEqual(store.currentMessages.count, 2)
        XCTAssertEqual(store.runs.filter { $0.threadID == "thr_release" }.count, 1)
    }

    func testApprovingTheExactStepContinuesAndClearsAttention() async {
        let store = fixtures()
        await store.respond(approvalID: "apr_release", choiceID: "approve")
        XCTAssertEqual(store.needsYouCount, 0)
        XCTAssertEqual(store.currentThread?.pendingApprovalCount, 0)
        let run = store.runs.first { $0.id == "run_waiting" }
        XCTAssertEqual(run?.status, .done)
        XCTAssertEqual(run?.approval?.status, .approved)
        XCTAssertTrue(store.currentMessages.last?.text.contains("Approved") == true)
    }

    func testRejectingCancelsTheRunAndRecordsTheDecision() async {
        let store = fixtures()
        await store.respond(approvalID: "apr_release", choiceID: "reject")
        XCTAssertEqual(store.needsYouCount, 0)
        let run = store.runs.first { $0.id == "run_waiting" }
        XCTAssertEqual(run?.status, .cancelled)
        XCTAssertEqual(run?.approval?.status, .rejected)
        XCTAssertTrue(store.currentMessages.last?.text.contains("will not take that step") == true)
    }

    func testStoppingAnActiveRunCancelsIt() {
        let store = fixtures()
        store.stop(runID: "run_running")
        let run = store.runs.first { $0.id == "run_running" }
        XCTAssertEqual(run?.status, .cancelled)
        XCTAssertEqual(run?.progress.last?.state, .stopped)
        XCTAssertEqual(store.runningCount, 0)
    }

    func testNewConversationStartsEmpty() {
        let store = fixtures()
        store.createThread()
        XCTAssertEqual(store.selectedTab, .chat)
        XCTAssertNotNil(store.currentThread)
        XCTAssertTrue(store.currentMessages.isEmpty)
        XCTAssertNil(store.currentRun)
        XCTAssertEqual(store.currentThread?.title, "New conversation")
    }

    func testConnectRejectsAnInsecureAddress() async {
        let store = AndyStore()
        await store.connect(server: "http://andy.example", code: "ABCD-EFGH")
        XCTAssertFalse(store.connected)
        XCTAssertTrue(store.connectError?.contains("HTTPS") == true)
    }

    func testConnectNeverPretendsToPairBeforeTheServiceExists() async {
        let store = AndyStore()
        await store.connect(server: "https://andy.example", code: "ABCD-EFGH")
        XCTAssertFalse(store.connected)
        XCTAssertTrue(store.connectError?.contains("not connected yet") == true)
    }
}
