import XCTest
import LakesideCore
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
        XCTAssertEqual(store.alertCount, 2)
        let approval = store.currentRun?.approval
        XCTAssertEqual(approval?.smart.kindLabel, "Release")
        XCTAssertEqual(approval?.smart.primaryActionLabel, "Approve merge")
        XCTAssertEqual(approval?.targetURL?.absoluteString, "https://github.com/lakesidegamedev/example/pull/1234")
    }

    func testDismissingAnAlertRemovesItFromTheActiveList() async {
        let store = fixtures()
        let first = try! XCTUnwrap(store.activeAlerts.first)
        await store.dismissAlert(id: first.id)
        XCTAssertEqual(store.alertCount, 1)
        XCTAssertFalse(store.activeAlerts.contains { $0.id == first.id })
    }

    func testAskAndyStartsAFreshConversationWhenCurrentThreadIsBusy() {
        let store = fixtures()
        let original = store.selectedThreadID
        store.askAndy(prompt: "Investigate Sentry group AHD-123")
        XCTAssertEqual(store.selectedTab, .chat)
        XCTAssertNotEqual(store.selectedThreadID, original)
        XCTAssertEqual(store.draft, "Investigate Sentry group AHD-123")
        XCTAssertNil(store.currentRun)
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

    func testConnectRequiresPairingCode() async {
        let store = AndyStore()
        await store.connect(server: "https://andy.example", code: "   ")
        XCTAssertFalse(store.connected)
        XCTAssertTrue(store.connectError?.contains("pairing code") == true)
    }

    func testWireMapsServerPayloads() throws {
        let threadJSON = try JSONValue.parse(#"{"id":"thr_01","title":"Release check","preview":"Worker pending.","createdAt":"2026-12-22T09:00:00.000Z","updatedAt":"2026-12-22T09:02:00.000Z","archived":false,"pendingApprovalCount":1,"activeRunId":"run_01"}"#)
        let thread = try XCTUnwrap(AndyWire.thread(threadJSON))
        XCTAssertEqual(thread.id, "thr_01")
        XCTAssertEqual(thread.pendingApprovalCount, 1)
        XCTAssertEqual(thread.activeRunID, "run_01")

        let messageJSON = try JSONValue.parse(#"{"id":"msg_01","threadId":"thr_01","role":"owner","text":"Which part is live?","createdAt":"2026-12-22T09:00:00.000Z","runId":"run_01","status":"final","attachments":[]}"#)
        let message = try XCTUnwrap(AndyWire.message(messageJSON))
        XCTAssertEqual(message.role, .owner)
        XCTAssertEqual(message.status, .final)
        XCTAssertEqual(message.runID, "run_01")

        let approvalJSON = try JSONValue.parse(#"{"id":"apr_01","runId":"run_01","threadId":"thr_01","revision":"1","title":"Approve?","summary":"Exact action.","choices":[{"id":"approve","label":"Approve","style":"primary","requiresUnlock":true},{"id":"reject","label":"Reject","style":"destructive","requiresUnlock":false}],"status":"pending","createdAt":"2026-12-22T09:00:00.000Z","expiresAt":null}"#)
        let approval = try XCTUnwrap(AndyWire.approval(approvalJSON))
        XCTAssertEqual(approval.revision, 1)
        XCTAssertEqual(approval.choices.map(\.id), ["approve", "reject"])

        let runJSON: JSONValue = .object([
            "id": .string("run_01"),
            "threadId": .string("thr_01"),
            "threadTitle": .string("Release check"),
            "status": .string("waiting"),
            "title": .string("Check the release"),
            "startedAt": .string("2026-12-22T09:00:00.000Z"),
            "updatedAt": .string("2026-12-22T09:02:00.000Z"),
            "endedAt": .null,
            "resultMessageId": .null,
            "error": .null,
            "progress": .array([
                .object([
                    "id": .string("step_01"),
                    "label": .string("Waiting for your decision"),
                    "state": .string("running"),
                    "updatedAt": .string("2026-12-22T09:02:00.000Z")
                ])
            ]),
            "approval": approvalJSON
        ])
        let run = try XCTUnwrap(AndyWire.run(runJSON))
        XCTAssertEqual(run.status, .waiting)
        XCTAssertEqual(run.approval?.id, "apr_01")
        XCTAssertEqual(run.progress.first?.state, .running)

        let alertJSON = try JSONValue.parse(#"{"id":"al_01","kind":"sentry","severity":"critical","title":"New Sentry group","summary":"A fatal group has 7 events.","targetLabel":"AHD-123","targetUrl":"https://lakeside-games.sentry.io/issues/123/","actionLabel":"Open in Sentry","actionUrl":"https://lakeside-games.sentry.io/issues/123/","prompt":"Investigate AHD-123.","source":"sentry","createdAt":"2026-12-22T09:00:00.000Z","updatedAt":"2026-12-22T09:01:00.000Z","dismissedAt":null}"#)
        let alert = try XCTUnwrap(AndyWire.alert(alertJSON))
        XCTAssertEqual(alert.id, "al_01")
        XCTAssertEqual(alert.severity, .critical)
        XCTAssertEqual(alert.kindTitle, "Sentry")
        XCTAssertEqual(alert.actionURL?.absoluteString, "https://lakeside-games.sentry.io/issues/123/")
        XCTAssertNil(alert.dismissedAt)

        let desktopJSON = try JSONValue.parse(#"{"url":"https://andy.lakesidegames.net/desktop/?token=1798267484.abc","expiresAt":"2026-12-26T06:44:44.000Z"}"#)
        let desktop = try XCTUnwrap(AndyWire.desktopSession(desktopJSON))
        XCTAssertEqual(desktop.url.host, "andy.lakesidegames.net")
        XCTAssertNotNil(desktop.expiresAt)

        let insecureDesktop = try JSONValue.parse(#"{"url":"http://andy.lakesidegames.net/desktop/?token=abc"}"#)
        XCTAssertNil(AndyWire.desktopSession(insecureDesktop))
    }

    func testDesktopTabLoadsCleanlyInFixtureMode() async {
        let store = fixtures()
        store.selectedTab = .desktop
        await store.loadDesktopSession()
        XCTAssertNil(store.desktopError)
        XCTAssertFalse(store.desktopLoading)
    }

    func testRunLookupMatchesMessageRunID() async {
        let store = fixtures()
        store.openThread("thr_brief")
        await store.send("What changed?")
        let last = try? XCTUnwrap(store.currentMessages.last)
        let linked = last.flatMap { store.run(for: $0) }
        XCTAssertNotNil(linked)
        XCTAssertEqual(linked?.status, .done)
        XCTAssertFalse(linked?.progress.isEmpty ?? true)
    }

    func testNativeSlashCommandsGoalModeAndSubThreads() async throws {
        let store = fixtures()
        store.openThread("thr_brief")

        await store.send("/model opencode-go/gpt-6-luna")
        XCTAssertEqual(store.currentThread?.model, "opencode-go/gpt-6-luna")

        await store.send("/reasoning high")
        XCTAssertEqual(store.currentThread?.reasoningEffort, "high")

        await store.send("/goal Verify worker recovery")
        XCTAssertEqual(store.currentThread?.goal?.status, .active)
        XCTAssertEqual(store.currentThread?.goal?.objective, "Verify worker recovery")

        await store.send("/subgoal Confirm queue drains")
        XCTAssertEqual(store.currentThread?.goal?.subgoals.count, 1)

        await store.send("/goal pause")
        XCTAssertEqual(store.currentThread?.goal?.status, .paused)

        await store.send("/thread Parallel checkout bug")
        XCTAssertEqual(store.currentThread?.parentThreadID, "thr_brief")
        XCTAssertEqual(store.currentThread?.title, "Parallel checkout bug")
        XCTAssertEqual(store.childThreads(of: "thr_brief").count, 1)

        await store.send("/desktop")
        XCTAssertEqual(store.selectedTab, .desktop)

        let goalJSON = try JSONValue.parse(#"{"threadId":"thr_1","objective":"Ship v2","status":"active","turnsUsed":2,"maxTurns":10,"subgoals":[{"id":"sg_1","text":"Tests pass","done":true}],"lastSummary":"Done step 1","updatedAt":"2026-12-25T15:00:00.000Z"}"#)
        let parsedGoal = try XCTUnwrap(AndyWire.goal(goalJSON))
        XCTAssertEqual(parsedGoal.turnsUsed, 2)
        XCTAssertEqual(parsedGoal.subgoals.first?.done, true)
    }

    func testRunDecodesStatusSummaryAndPhaseLabel() throws {
        let json = try JSONValue.parse(#"{"id":"run_1","threadId":"thr_1","threadTitle":"Deploy","status":"running","title":"Deploy updates","startedAt":"2026-12-26T08:00:00.000Z","updatedAt":"2026-12-26T08:04:00.000Z","progress":[],"statusSummary":"I am currently deploying the latest updates to the game server.","phaseLabel":"Reviewing results · 🛰️ Paseo"}"#)
        let run = try XCTUnwrap(AndyWire.run(json))
        XCTAssertEqual(run.statusSummary, "I am currently deploying the latest updates to the game server.")
        XCTAssertEqual(run.phaseLabel, "Reviewing results · 🛰️ Paseo")
    }
}
