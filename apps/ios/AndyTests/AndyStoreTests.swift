import XCTest
import LakesideCore
@testable import Andy

@MainActor
final class AndyStoreTests: XCTestCase {
    private func fixtures() -> AndyStore {
        let store = AndyStore(fixtures: true)
        store.simulateLatency = false
        store.openThread("thr_release")
        return store
    }

    func testTheWorkboardFollowsADecisionAndSaysWhoMadeIt() async throws {
        let store = fixtures()
        await store.loadBoard()
        var board = try XCTUnwrap(store.board)
        XCTAssertEqual(board.decisions.filter(\.open).map(\.id), ["apr_release"])
        XCTAssertEqual(board.outcome(board.decisions[1]), "Approved by Sam on Discord")
        XCTAssertEqual(board.decisions[0].places.compactMap(\.person), ["owner", "usr_sam"])
        XCTAssertEqual(board.name("owner"), "You")
        let saved = await store.respond(approvalID: "apr_release", choiceID: "reject")
        XCTAssertTrue(saved)
        await store.loadBoard()
        board = try XCTUnwrap(store.board)
        XCTAssertFalse(board.decisions.contains(where: \.open))
        let shared = await store.sharedThread("bth_plan")
        XCTAssertEqual(shared?.posts.count, 3)
    }

    func testOnlyAnAccountWithoutConversationsIsBoardOnly() throws {
        let other = AndyWire.capabilities(try JSONValue.parse(#"{"tools":true,"board":true}"#))
        XCTAssertTrue(other.board && !other.chat)
        let old = AndyWire.capabilities(try JSONValue.parse(#"{"dashboard":true}"#))
        XCTAssertTrue(old.chat && !old.board)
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

    func testOffersAreNumberedAndABrokenOneIsNotCounted() {
        let text = "```thread\n{\"title\":\"One\",\"goal\":\"First\",\"effort\":\"high\"}\n```\n```thread\nbroken\n```\n```thread\n{\"title\":\"Two\",\"goal\":\"Second\"}\n```"
        let offers = AndyBlockParser.parse(text).compactMap { block -> AndyThreadOffer? in if case .thread(let offer) = block { return offer } else { return nil } }
        XCTAssertEqual(offers.map(\.title), ["One", "Two"])
        XCTAssertEqual(offers.map(\.index), [0, 1])
        XCTAssertEqual(offers.map(\.effort), [.high, nil])
        XCTAssertEqual(AndyText.plain("```report\n{\"thread\":\"thr_a\",\"title\":\"Bank lending\",\"state\":\"done\",\"line\":\"Banks lend again.\"}\n```"), "Bank lending: Banks lend again.")
    }

    func testWordsStoppedAndSentAgainShowOnce() {
        func message(_ id: String, _ role: AndyMessageRole, _ text: String, _ status: AndyMessageStatus = .final) -> AndyMessage {
            AndyMessage(id: id, role: role, text: text, at: Date(), status: status)
        }
        let stopped = [message("1", .owner, "Go"), message("2", .andy, "Stopped before Andy answered.", .cancelled), message("3", .owner, "Go"), message("4", .andy, "Done.")]
        XCTAssertEqual(AndyTranscript.shown(stopped).map(\.id), ["3", "4"])
        let answered = [message("1", .owner, "Go"), message("2", .andy, "Done."), message("3", .owner, "Go")]
        XCTAssertEqual(AndyTranscript.shown(answered).map(\.id), ["1", "2", "3"])
    }

    func testReadMarksForgetNothingAndStartQuiet() {
        let defaults = UserDefaults(suiteName: "andy-marks-test")!
        defaults.removePersistentDomain(forName: "andy-marks-test")
        var marks = AndyReadMarks(defaults: defaults)
        XCTAssertFalse(marks.isNew("a", Date().addingTimeInterval(-600)))
        XCTAssertTrue(marks.isNew("a", Date().addingTimeInterval(60)))
        marks.read("a", at: Date().addingTimeInterval(120), defaults: defaults)
        XCTAssertFalse(AndyReadMarks(defaults: defaults).isNew("a", Date().addingTimeInterval(60)))
    }

    func testDismissingAnAlertRemovesItFromTheActiveList() async {
        let store = fixtures()
        let first = try! XCTUnwrap(store.activeAlerts.first)
        await store.dismissAlert(id: first.id)
        XCTAssertEqual(store.alertCount, 1)
        XCTAssertFalse(store.activeAlerts.contains { $0.id == first.id })
    }

    func testClearingAlertsEmptiesTheList() async {
        let store = fixtures()
        await store.clearAlerts()
        XCTAssertEqual(store.alertCount, 0)
    }

    func testFinishedStepsReadAsDoneAndRepeatsJoin() {
        let at = Date()
        let rows = AndyStepRow.rows([
            AndyProgressStep(id: "a", label: "Running a host command", state: .failed, at: at),
            AndyProgressStep(id: "b", label: "Running a host command", state: .done, at: at),
            AndyProgressStep(id: "c", label: "Running a host command", state: .done, at: at),
            AndyProgressStep(id: "d", label: "Thinking", state: .done, at: at),
            AndyProgressStep(id: "e", label: "Reading source files", state: .running, at: at)
        ])
        XCTAssertEqual(rows.map(\.text), ["Tried running a host command", "Ran a host command"])
        XCTAssertEqual(rows.map(\.count), [1, 2])
    }

    func testWhatHeSaysSitsBetweenTheStepsAroundIt() {
        let at = Date()
        let parts = AndyStepPart.parts(AndyStepRow.rows([
            AndyProgressStep(id: "a", label: "Checking error reports", state: .done, at: at),
            AndyProgressStep(id: "b", label: "Found it. I'm fixing it now.", state: .done, at: at, said: []),
            AndyProgressStep(id: "c", label: "Restarting the game", state: .done, at: at),
            AndyProgressStep(id: "d", label: "Testing the fix", state: .done, at: at)
        ]))
        XCTAssertEqual(parts.map(\.words?.text), [nil, "Found it. I'm fixing it now."])
        XCTAssertEqual(parts.map { $0.steps.map(\.text) }, [["Checked error reports"], ["Restarted the game", "Tested the fix"]])
    }

    func testAMessageForAPlayerKeepsOneKeyAndFollowUpsAreFound() throws {
        let text = """
        Fixed.

        ```message
        {"to":"Riley Sampleton","text":"Hi Riley."}
        ```

        ```next
        ["Check others",{"do":"review","label":"Review the fix","say":"Review PR 12."},{"do":"new","label":"Watch it"},{"do":"fix"}]
        ```
        """
        XCTAssertEqual(AndyFollowUpState.steps(in: text), [AndyNext("Check others"), AndyNext("Review the fix", say: "Review PR 12.", job: "review"), AndyNext("Watch it", job: "new")])
        XCTAssertEqual(AndyFollowUpState.steps(in: text).map(\.symbol), [nil, "eye", nil])
        guard case .message(let note) = AndyBlockParser.parse(text)[1] else { return XCTFail("No message") }
        XCTAssertEqual(note.to, "Riley Sampleton")
        XCTAssertEqual(note.key, try XCTUnwrap(AndyPlayerNote(.object(["to": .string("Riley Sampleton"), "text": .string("Hi Riley.")]))).key)
        XCTAssertEqual(note.key.count, 37)
        XCTAssertNil(AndyPlayerNote(.object(["to": .string("Riley Sampleton")])))
    }

    func testTheWorkingLineSaysWhatHeIsDoing() {
        let at = Date()
        var run = AndyRun(id: "r", threadID: "t", threadTitle: "", status: .running, title: "", startedAt: at, updatedAt: at, progress: [
            AndyProgressStep(id: "a", label: "Thinking", state: .running, at: at)
        ])
        XCTAssertEqual(run.doing, "Reading your message…")
        run.progress.append(AndyProgressStep(id: "b", label: "Checking error reports", state: .running, at: at))
        XCTAssertEqual(run.doing, "Checking error reports…")
        run.note = "Checking which problems are still happening…"
        XCTAssertEqual(run.doing, "Checking which problems are still happening…")
        run.status = .stopping
        XCTAssertEqual(run.doing, "Stopping…")
    }

    func testAReplyThatWasNotWatchedShowsAtOnce() {
        XCTAssertEqual(AndyPacer("Done.", streaming: false).shown, "Done.")
    }

    func testAskAndyStartsAFreshConversationWhenCurrentThreadIsBusy() {
        let store = fixtures()
        let original = store.selectedThreadID
        store.askAndy(prompt: "Investigate Sentry group AHD-123")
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

    func testNewConversationIsHomeAndTheFirstMessageCreatesIt() async {
        let store = fixtures()
        let count = store.threads.count
        store.createThread()
        XCTAssertNil(store.currentThread)
        XCTAssertEqual(store.threads.count, count)
        store.setFullAccess(true)
        store.setModel("opencode-go/claude-haiku-5-5")
        await store.send("Look at the queue")
        XCTAssertEqual(store.threads.count, count + 1)
        XCTAssertEqual(store.currentThread?.title, "Look at the queue")
        XCTAssertEqual(store.currentThread?.fullAccess, true)
        XCTAssertEqual(store.currentThread?.model, "opencode-go/claude-haiku-5-5")
        XCTAssertEqual(store.options, AndyThreadOptions())
    }

    func testEveryModelIsOfferedAndSearchable() async {
        let store = fixtures()
        store.goHome()
        await store.loadModels()
        XCTAssertTrue(store.isChosen(nil))
        store.setModel("opencode-go/grok-4.7")
        XCTAssertTrue(store.isChosen("opencode-go/grok-4.7"))
        XCTAssertFalse(store.isChosen("opencode-go/claude-haiku-5-5"))
        let found = AndyModelPicker.matching("grok", in: store.modelProviders)
        XCTAssertEqual(found.map(\.models), [["grok-4.7"]])
        XCTAssertEqual(AndyModelPicker.matching("ollama", in: store.modelProviders).first?.models.count, 2)
        XCTAssertTrue(AndyModelPicker.matching("nothing", in: store.modelProviders).isEmpty)
    }

    func testMostUsedModelsRiseAndOldOnesFade() throws {
        let providers = [AndyModelProvider(id: "a", name: "A", models: ["one", "two", "three"])]
        var use = AndyModelUse()
        XCTAssertEqual(use.top(4, from: providers), [])
        for _ in 0..<3 { use.record("a/one") }
        use.record("a/two")
        use.record("gone/model")
        XCTAssertEqual(use.top(4, from: providers), ["a/one", "a/two"])
        for _ in 0..<5 { use.record("a/three") }
        XCTAssertEqual(use.top(1, from: providers), ["a/three"])
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "andy-model-use-test"))
        defer { defaults.removePersistentDomain(forName: "andy-model-use-test") }
        use.save(defaults)
        XCTAssertEqual(AndyModelUse.load(defaults).top(1, from: providers), ["a/three"])
    }

    func testDraftsStayWithTheirConversation() {
        let store = fixtures()
        store.draft = "half a thought"
        store.openThread("thr_brief")
        XCTAssertEqual(store.draft, "")
        store.openThread("thr_release")
        XCTAssertEqual(store.draft, "half a thought")
        store.goHome()
        XCTAssertEqual(store.draft, "")
    }

    func testAQueuedMessageGoesOutWhenTheRunEndsAndComesBackWhenStopped() async throws {
        let store = fixtures()
        store.queueNext("then check the phone", threadID: "thr_release")
        store.queueNext("and the tablet", threadID: "thr_release")
        XCTAssertEqual(store.queued["thr_release"], "then check the phone\nand the tablet")
        store.stop(runID: "run_waiting")
        XCTAssertNil(store.queued["thr_release"])
        XCTAssertEqual(store.draft, "then check the phone\nand the tablet")
    }

    func testSteeringAddsToTheRunInProgress() async {
        let store = fixtures()
        store.openThread("thr_turn")
        await store.steer("check phase nine first", threadID: "thr_turn")
        let run = store.activeRun(in: "thr_turn")
        XCTAssertEqual(run?.progress.last?.label, "Steered: check phase nine first")
        XCTAssertEqual(store.messages["thr_turn"]?.count, 1)
    }

    func testChangingASettingLeavesNoLineInTheConversation() async throws {
        let store = fixtures()
        store.openThread("thr_brief")
        let count = store.currentMessages.count
        store.setEffort(.high)
        store.setModel("openai-codex/gpt-6-luna")
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(store.currentThread?.effort, .high)
        XCTAssertEqual(store.currentThread?.model, "openai-codex/gpt-6-luna")
        XCTAssertEqual(store.currentMessages.count, count)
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

    func testDesktopOpensInlineInAConversationAndFullElsewhere() async {
        let store = fixtures()
        store.openDesktop()
        XCTAssertTrue(store.showsDesktop(in: "thr_release"))
        XCTAssertNil(store.panel)
        store.goHome()
        store.openDesktop()
        XCTAssertEqual(store.panel, .desktop)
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
        XCTAssertTrue(store.showsDesktop(in: try XCTUnwrap(store.selectedThreadID)))

        let goalJSON = try JSONValue.parse(#"{"threadId":"thr_1","objective":"Ship v2","status":"active","turnsUsed":2,"maxTurns":10,"subgoals":[{"id":"sg_1","text":"Tests pass","done":true}],"lastSummary":"Done step 1","updatedAt":"2026-12-25T15:00:00.000Z"}"#)
        let parsedGoal = try XCTUnwrap(AndyWire.goal(goalJSON))
        XCTAssertEqual(parsedGoal.turnsUsed, 2)
        XCTAssertEqual(parsedGoal.subgoals.first?.done, true)
    }

    func testShortDropsStayQuietAndTheOwnersOwnFailuresDoNot() {
        XCTAssertTrue(AndyStore.isConnection(URLError(.networkConnectionLost)))
        XCTAssertTrue(AndyStore.isConnection(AndyAPIError(status: 0, code: "network", message: "", retryable: true)))
        XCTAssertFalse(AndyStore.isConnection(AndyAPIError(status: 409, code: "conflict", message: "", retryable: false)))
    }

    func testRouteAndEffortArriveFromTheServer() throws {
        let thread = try XCTUnwrap(AndyWire.thread(JSONValue.parse(#"{"id":"thr_1","title":"a","effort":{"mode":"medium_high","level":"high"}}"#)))
        XCTAssertEqual(thread.effort, .mediumHigh)
        XCTAssertNil(try XCTUnwrap(AndyWire.thread(JSONValue.parse(#"{"id":"thr_1","effort":{"mode":"auto","level":null}}"#))).effort)
        let run = try XCTUnwrap(AndyWire.run(JSONValue.parse(#"{"id":"run_1","threadId":"thr_1","status":"running","route":{"level":"max","mode":"auto","provider":"antigravity","model":"gemini-4-hydrogen","reasoning":"high"}}"#)))
        XCTAssertEqual(run.route, AndyRoute(level: .max, model: "gemini-4-hydrogen"))
    }

    func testNamesBecomeLinksOnlyWhereTheyAreMeant() throws {
        let value = try JSONValue.parse(#"{"id":"m","role":"andy","text":"","names":[{"kind":"player","id":"p1","name":"Ann Test","discord":{"id":"12","name":"ann"}},{"kind":"player","id":"p2","name":"Victor"},{"kind":"company","id":"c1","name":"Test Works","ticker":"TW","price":2.5},{"kind":"company","id":"c2","name":"Big Test Works"},{"kind":"odd","id":"x","name":"No"}]}"#)
        let names = try XCTUnwrap(AndyWire.message(value)).names
        XCTAssertEqual(names.map(\.key), ["p1", "p2", "c1", "c2"])
        XCTAssertEqual(names[0].discord?.url?.absoluteString, "https://discord.com/users/12")
        func links(_ text: String) -> [String] {
            AndyNaming.linked(inline(text), names).runs.compactMap { $0.link?.absoluteString }
        }
        XCTAssertEqual(links("**Ann Test** met Ann Tester and Victor."), ["andy-name://player/p1"])
        XCTAssertEqual(links("[Victor](name:player) and [Nobody](name:player)"), ["andy-name://player/p2"])
        XCTAssertEqual(links("Big Test Works beat Test Works"), ["andy-name://company/c2", "andy-name://company/c1"])
        XCTAssertEqual(links("[Ann Test](https://example.com)"), ["https://example.com"])
    }

    func testTheWordsTheOwnerTypedBecomeTheLink() throws {
        let value = try JSONValue.parse(#"{"id":"m","role":"owner","text":"","names":[{"kind":"player","id":"p1","name":"Ann Test","as":"ann"}]}"#)
        let names = try XCTUnwrap(AndyWire.message(value)).names
        let linked = AndyNaming.linked(AttributedString("ask ann, not Anna"), names)
        XCTAssertEqual(linked.runs.compactMap { $0.link?.absoluteString }, ["andy-name://player/p1"])
    }

    func testWhatWasLookedAtGoesWithOneMessageAndGoesStale() {
        let store = fixtures()
        store.saw("name card", item: "Ann Test")
        XCTAssertEqual(store.takeSeen(), ["screen": "name card", "item": "Ann Test"])
        XCTAssertNil(store.takeSeen())
        store.saw("alerts", at: Date(timeIntervalSinceNow: -600))
        XCTAssertNil(store.takeSeen())
    }

    func testPeopleAndNextStepsAreDrawnAndNotReadAloud() {
        let text = "Hi.\n```people\n[{\"who\":[\"Ann Test\"],\"detail\":\"d\",\"value\":\"98%\",\"tone\":\"warn\"}]\n```\n```next\n[\"Do it\"]\n```"
        XCTAssertEqual(AndyBlockParser.parse(text), [.paragraph("Hi."), .people([AndyPeopleRow(who: ["Ann Test"], detail: "d", value: "98%", tone: .warn)]), .next([AndyNext("Do it")])])
        XCTAssertEqual(AndyText.spoken(text, streaming: false), "Hi.")
    }

    func testModelsShowTheirMakerAndAReadableName() {
        XCTAssertEqual(AndyFormat.modelName("deepseek-v4.1-flash:1214"), "DeepSeek V4.1 Flash")
        XCTAssertEqual(AndyFormat.modelName("claude-haiku-5-5"), "Claude Haiku 5.5")
        XCTAssertEqual(AndyFormat.modelName("antigravity/gemini-4-hydrogen"), "Gemini 4 Hydrogen")
        XCTAssertEqual(AndyBrand(model: "gemini-4-hydrogen"), .gemini)
        XCTAssertNil(AndyBrand(model: "something-else"))
        for brand in AndyBrand.allCases { XCTAssertNotNil(UIImage(named: brand.logo), brand.logo) }
        XCTAssertNotNil(UIImage(named: "logo-discord-small"))
    }

    func testWidgetsParseMoveAndPairUp() async throws {
        let store = fixtures()
        await store.loadWidgets()
        XCTAssertEqual(store.widgets.map(\.id), ["wid_players", "wid_disk", "wid_turns", "wid_tickets", "wid_health"])
        XCTAssertEqual(store.widgets.map(\.blocks.count), [1, 1, 2, 1, 2])
        store.moveWidget("wid_turns", onto: "wid_players")
        XCTAssertEqual(store.widgets.first?.id, "wid_turns")
        store.moveWidget("wid_turns", onto: "wid_health")
        XCTAssertEqual(store.widgets.last?.id, "wid_turns")
        store.resizeWidget("wid_disk", .large)
        XCTAssertEqual(store.widgets.first { $0.id == "wid_disk" }?.size, .large)
        store.removeWidget("wid_disk")
        XCTAssertEqual(store.widgets.count, 4)
        XCTAssertEqual(AndyWidgetGrid.rows([.small, .small, .medium, .small, .large, .small, .small, .small]), [[0, 1], [2], [3], [4], [5, 6], [7]])
        XCTAssertEqual(AndyBlockParser.parse("```widget\n{\"id\":\"wid_players\"}\n```"), [.widget("wid_players")])
    }

    func testOpeningAChatGoesStraightToTheEnd() {
        let scroll = AndyScrollMemory()
        let opened = Date(timeIntervalSince1970: 1_000)
        scroll.opened = opened
        scroll.box = 700
        scroll.end = 760
        XCTAssertFalse(scroll.glides(at: opened.addingTimeInterval(0.4)))
        XCTAssertTrue(scroll.glides(at: opened.addingTimeInterval(3)))
        scroll.end = 9_000
        XCTAssertFalse(scroll.glides(at: opened.addingTimeInterval(3)))
    }

    func testAnAnsweredQuestionShowsWhatWasChosen() throws {
        guard case .choice(let one) = AndyBlockParser.parse("```ask\n{\"question\":\"Fix it?\",\"options\":[\"Yes, build it\",\"Leave it\"]}\n```").first else { return XCTFail("no choice") }
        XCTAssertEqual(one.picked(in: "Yes, build it"), ["Yes, build it"])
        XCTAssertEqual(one.picked(in: "Only on Tuesday"), [])
        guard case .choice(let many) = AndyBlockParser.parse("```ask\n{\"question\":\"Which?\",\"options\":[\"Fast, cheap\",\"Safe\",\"Later\"],\"multi\":true}\n```").first else { return XCTFail("no choice") }
        XCTAssertEqual(many.picked(in: "Fast, cheap, Later"), ["Fast, cheap", "Later"])
        XCTAssertEqual(many.picked(in: "Safe and sound"), [])
    }

    func testAWatchReadsWhatItKnowsAndSurvivesWhatItDoesNot() throws {
        let value = try JSONValue.parse("""
        {"id":"wch_1","threadId":"thr_side","threadTitle":"Bond prices","parentThreadId":"thr_main","messageId":"msg_1","goal":"merge",
         "pull":{"number":42,"url":"https://github.com/lakesidegamedev/example/pull/42"},"state":"watching","title":"Watching PR #42",
         "line":"I'll check it.","steps":[{"key":"checks","label":"Checks running","state":"done"},{"key":"merge","label":"Merging","state":"now"},
         {"key":"later","label":"Something new","state":"unheard"},{"key":"broken"}],
         "startedAt":"2026-12-30T15:00:00Z","endedAt":null,"runId":null,"approvalRunId":null}
        """)
        let watch = try XCTUnwrap(AndyWatch(value))
        XCTAssertEqual(watch.steps.map(\.state), [.done, .now, .next])
        XCTAssertEqual(watch.parentThreadID, "thr_main")
        XCTAssertEqual(watch.pull?.lastPathComponent, "42")
        XCTAssertTrue(watch.active)
        XCTAssertNil(watch.runID)
        XCTAssertNil(watch.endedAt)
        var newer = value.object
        newer["state"] = .string("unheard")
        newer["pull"] = .null
        XCTAssertEqual(AndyWatch(.object(newer))?.active, false)
        XCTAssertNil(AndyWatch(.object(newer))?.pull)
        newer["startedAt"] = .null
        XCTAssertNil(AndyWatch(.object(newer)))
        XCTAssertEqual(AndyWatch.lasted(95), "1:35")
        XCTAssertEqual(AndyWatch.lasted(7500), "2 h 5 min")
    }

    func testAWatchSitsUnderItsReplyAndInTheMainChat() {
        let start = Date(timeIntervalSince1970: 1_000)
        func said(_ id: String, _ after: TimeInterval) -> AndyMessage {
            AndyMessage(id: id, role: .andy, text: "Done.", at: start.addingTimeInterval(after), status: .final)
        }
        let messages = [said("one", 0), said("two", 100), said("three", 200)]
        func place(_ watch: AndyWatch, thread: String = "thr_side", main: Bool = false) -> String? {
            AndyWatch.placed([watch], thread: thread, main: main, messages: messages).first?.key
        }
        var watch = AndyWatch(id: "wch_1", threadID: "thr_side", parentThreadID: "thr_main", messageID: "two", title: "Watching PR #42",
                              state: .watching, startedAt: start.addingTimeInterval(90))
        XCTAssertEqual(place(watch), "two")
        XCTAssertEqual(place(watch, thread: "thr_main", main: true), "")
        XCTAssertNil(place(watch, thread: "thr_other", main: true))
        watch.messageID = "unwritten"
        XCTAssertEqual(place(watch), "")
        watch.state = .done
        watch.endedAt = start.addingTimeInterval(150)
        XCTAssertEqual(place(watch), "one")
        XCTAssertEqual(place(watch, thread: "thr_main", main: true), "two")
        watch.approvalRunID = "ext_1"
        XCTAssertEqual(place(watch, thread: "thr_main", main: true), "")
        watch.state = .replaced
        XCTAssertNil(place(watch, thread: "thr_main", main: true))
        XCTAssertNil(place(watch))
    }

    func testOnePullRequestIsOneLine() {
        let start = Date(timeIntervalSince1970: 1_000)
        let messages = [AndyMessage(id: "one", role: .andy, text: "Done.", at: start, status: .final), AndyMessage(id: "two", role: .andy, text: "Done.", at: start.addingTimeInterval(100), status: .final)]
        func watch(_ id: String, _ message: String, _ after: TimeInterval, pull: String?) -> AndyWatch {
            AndyWatch(id: id, threadID: "t", messageID: message, title: id, state: .done, pull: pull.flatMap { URL(string: $0) }, startedAt: start.addingTimeInterval(after))
        }
        let link = "https://github.com/lakesidegamedev/example/pull/1"
        let placed = AndyWatch.placed([watch("old", "one", 1, pull: link), watch("new", "two", 101, pull: link), watch("other", "one", 2, pull: nil)], thread: "t", main: false, messages: messages)
        XCTAssertEqual(placed["one"]?.map(\.id), ["other"])
        XCTAssertEqual(placed["two"]?.map(\.id), ["new"])
    }

    func testAPlanRunningLowIsOneLineAndNotAnAlert() {
        let now = Date(timeIntervalSince1970: 1_798_700_000)
        func alert(_ id: String, _ title: String, _ summary: String = "", kind: String = "quota") -> AndyAlert {
            AndyAlert(id: id, kind: kind, severity: .warning, title: title, summary: summary, createdAt: now, updatedAt: now)
        }
        let two = [alert("a", "Ollama Cloud quota warning", "Reset: <t:1799020800:R>"), alert("b", "ollama-cloud is almost used up")]
        let note = AndyPlanNote.from(two, now: now)
        XCTAssertEqual(note?.text.hasPrefix("Ollama is nearly used up until "), true)
        XCTAssertEqual(note, AndyPlanNote.from(two.reversed(), now: now))
        XCTAssertNil(AndyPlanNote.from([alert("c", "Turn worker", kind: "turn")], now: now))
        XCTAssertNil(AndyPlanNote.left(limit: 40, used: 20))
        XCTAssertEqual(AndyPlanNote.left(limit: 40, used: 38), "2 requests left today")
        XCTAssertNil(AndyPlanNote.left(limit: 3, used: 1))
        XCTAssertEqual(AndyPlanNote.left(limit: 3, used: 3), "That was your last request for today.")
    }

    func testAnOlderServerOffersNoWatches() async {
        XCTAssertFalse(AndyWire.capabilities(.object(["chat": .bool(true)])).watches)
        XCTAssertTrue(AndyWire.capabilities(.object(["watches": .bool(true)])).watches)
        let store = fixtures()
        XCTAssertTrue(store.watches.isEmpty)
        await store.refreshWatches()
        XCTAssertTrue(store.watches.isEmpty)
    }
}
