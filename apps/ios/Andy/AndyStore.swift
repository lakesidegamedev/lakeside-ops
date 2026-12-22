import Foundation
import LakesideCore

@MainActor
final class AndyStore: ObservableObject {
    @Published var connected = false
    @Published var connection: AndyConnection?
    @Published var threads: [AndyThread] = []
    @Published var messages: [String: [AndyMessage]] = [:]
    @Published var runs: [AndyRun] = []
    @Published var selectedThreadID: String?
    @Published var selectedTab: AndyTab = .chat
    @Published var connectError: String?
    @Published var pairing = false

    private(set) var fixtureMode = false
    var simulateLatency = true
    private var runTasks: [String: Task<Void, Never>] = [:]
    private var serial = 0

    init(fixtures: Bool = false) {
        if fixtures { loadFixtures() }
    }

    var currentThread: AndyThread? {
        guard let selectedThreadID else { return nil }
        return threads.first { $0.id == selectedThreadID }
    }

    var currentMessages: [AndyMessage] {
        guard let selectedThreadID else { return [] }
        return messages[selectedThreadID] ?? []
    }

    var currentRun: AndyRun? {
        guard let selectedThreadID else { return nil }
        return activeRun(in: selectedThreadID)
    }

    var pendingApprovals: [AndyApproval] {
        runs.compactMap { run in
            guard let approval = run.approval, approval.status == .pending else { return nil }
            return approval
        }
    }

    var needsYouCount: Int { pendingApprovals.count }

    var runningCount: Int {
        runs.filter { $0.status == .running || $0.status == .queued || $0.status == .stopping }.count
    }

    func connect(server: String, code: String) async {
        connectError = nil
        do {
            _ = try ServerOrigin.url(server.trimmingCharacters(in: .whitespacesAndNewlines))
        } catch {
            connectError = "Enter an HTTPS address for your Andy server."
            return
        }
        guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            connectError = "Enter the pairing code from your server."
            return
        }
        // Pairing is wired once the app service exists. Never pretend the shell
        // is connected to a server that has not issued a device token.
        connectError = "The Andy app service is not connected yet. This build contains the app shell."
    }

    #if DEBUG
    func openPreview() {
        loadFixtures()
    }
    #endif

    func disconnect() {
        for task in runTasks.values { task.cancel() }
        runTasks = [:]
        connected = false
        connection = nil
        threads = []
        messages = [:]
        runs = []
        selectedThreadID = nil
        selectedTab = .chat
        connectError = nil
        fixtureMode = false
    }

    func createThread() {
        guard connected else { return }
        serial += 1
        let id = "thr_local_\(serial)"
        let thread = AndyThread(
            id: id,
            title: "New conversation",
            preview: "Start a new conversation with Andy.",
            updatedAt: Date(),
            pendingApprovalCount: 0,
            activeRunID: nil
        )
        threads.insert(thread, at: 0)
        messages[id] = []
        selectedThreadID = id
        selectedTab = .chat
    }

    func openThread(_ id: String) {
        guard threads.contains(where: { $0.id == id }) else { return }
        selectedThreadID = id
        selectedTab = .chat
    }

    func activeRun(in threadID: String) -> AndyRun? {
        runs.first { $0.threadID == threadID && $0.status.isActive }
    }

    func filteredRuns(_ filter: AndyActivityFilter) -> [AndyRun] {
        let sorted = runs.sorted { $0.updatedAt > $1.updatedAt }
        switch filter {
        case .all: return sorted
        case .needsYou: return sorted.filter { $0.approval?.status == .pending || $0.status == .waiting }
        case .running: return sorted.filter { $0.status == .running || $0.status == .queued || $0.status == .stopping }
        case .done: return sorted.filter { $0.status == .done || $0.status == .failed || $0.status == .cancelled }
        }
    }

    func send(_ text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard connected, let threadID = selectedThreadID, !trimmed.isEmpty else { return }
        guard activeRun(in: threadID) == nil else { return }
        guard let threadIndex = threads.firstIndex(where: { $0.id == threadID }) else { return }

        let now = Date()
        serial += 1
        let ownerID = "msg_local_\(serial)"
        let owner = AndyMessage(id: ownerID, role: .owner, text: trimmed, at: now, status: .final)
        messages[threadID, default: []].append(owner)

        let runID = "run_local_\(serial)"
        serial += 1
        let replyID = "msg_local_\(serial)"
        let placeholder = AndyMessage(id: replyID, role: .andy, text: "", at: now.addingTimeInterval(0.01), status: .streaming, runID: runID)
        messages[threadID, default: []].append(placeholder)

        let run = AndyRun(
            id: runID,
            threadID: threadID,
            threadTitle: threads[threadIndex].title,
            status: .running,
            title: trimmed,
            startedAt: now,
            updatedAt: now,
            endedAt: nil,
            resultMessageID: nil,
            errorMessage: nil,
            progress: [
                AndyProgressStep(id: "step_\(serial)_1", label: "Thinking", state: .running, at: now)
            ],
            approval: nil
        )
        runs.insert(run, at: 0)
        threads[threadIndex].preview = trimmed
        threads[threadIndex].updatedAt = now
        refreshThreadSummary(threadID)

        guard fixtureMode else { return }
        if simulateLatency {
            runTasks[runID] = Task { [weak self] in
                guard let self else { return }
                await self.completeFixtureRun(runID: runID, threadID: threadID, messageID: replyID, prompt: trimmed)
            }
        } else {
            await completeFixtureRun(runID: runID, threadID: threadID, messageID: replyID, prompt: trimmed)
        }
    }

    func stop(runID: String) {
        runTasks[runID]?.cancel()
        runTasks[runID] = nil
        guard let runIndex = runs.firstIndex(where: { $0.id == runID }), runs[runIndex].status.isActive else { return }
        let now = Date()
        let threadID = runs[runIndex].threadID
        if var approval = runs[runIndex].approval, approval.status == .pending {
            approval.status = .withdrawn
            approval.revision += 1
            runs[runIndex].approval = approval
        }
        runs[runIndex].status = .cancelled
        runs[runIndex].endedAt = now
        runs[runIndex].updatedAt = now
        for index in runs[runIndex].progress.indices where runs[runIndex].progress[index].state == .running {
            runs[runIndex].progress[index].state = .stopped
            runs[runIndex].progress[index].at = now
        }
        if var list = messages[threadID], let index = list.firstIndex(where: { $0.runID == runID && $0.status == .streaming }) {
            list[index].status = .cancelled
            if list[index].text.isEmpty { list[index].text = "Stopped before Andy answered." }
            list[index].at = now
            messages[threadID] = list
        }
        refreshThreadSummary(threadID)
    }

    func respond(approvalID: String, choiceID: String) async {
        guard let runIndex = runs.firstIndex(where: { $0.approval?.id == approvalID }),
              var approval = runs[runIndex].approval,
              approval.status == .pending,
              let choice = approval.choices.first(where: { $0.id == choiceID }) else { return }
        let now = Date()
        let threadID = runs[runIndex].threadID
        approval.revision += 1
        runs[runIndex].approval = approval
        runs[runIndex].updatedAt = now

        if choice.id == "reject" || choice.style == .destructive {
            var updated = approval
            updated.status = .rejected
            runs[runIndex].approval = updated
            runs[runIndex].status = .cancelled
            runs[runIndex].endedAt = now
            for index in runs[runIndex].progress.indices where runs[runIndex].progress[index].state == .running {
                runs[runIndex].progress[index].state = .stopped
                runs[runIndex].progress[index].at = now
            }
            _ = appendMessage("Understood. I will not take that step.", threadID: threadID, at: now)
            refreshThreadSummary(threadID)
            return
        }

        var updated = approval
        updated.status = .approved
        runs[runIndex].approval = updated
        runs[runIndex].status = .running
        if let last = runs[runIndex].progress.indices.last {
            runs[runIndex].progress[last].state = .done
            runs[runIndex].progress[last].at = now
        }
        serial += 1
        runs[runIndex].progress.append(AndyProgressStep(
            id: "step_\(serial)_approval",
            label: "Continuing with the approved step",
            state: .running,
            at: now
        ))
        serial += 1
        let replyID = "msg_local_\(serial)"
        let placeholder = AndyMessage(
            id: replyID,
            role: .andy,
            text: "",
            at: now,
            status: .streaming,
            runID: runs[runIndex].id
        )
        messages[threadID, default: []].append(placeholder)
        refreshThreadSummary(threadID)

        guard fixtureMode else { return }
        let runID = runs[runIndex].id
        if simulateLatency {
            runTasks[runID] = Task { [weak self] in
                guard let self else { return }
                await self.completeApprovalRun(runID: runID, threadID: threadID, messageID: replyID)
            }
        } else {
            await completeApprovalRun(runID: runID, threadID: threadID, messageID: replyID)
        }
    }

    private func completeFixtureRun(runID: String, threadID: String, messageID: String, prompt: String) async {
        if simulateLatency { try? await Task.sleep(for: .milliseconds(350)) }
        guard !Task.isCancelled, let runIndex = runs.firstIndex(where: { $0.id == runID }), runs[runIndex].status == .running else {
            runTasks[runID] = nil
            return
        }
        let now = Date()
        if let first = runs[runIndex].progress.indices.first {
            runs[runIndex].progress[first].state = .done
            runs[runIndex].progress[first].at = now
        }
        serial += 1
        runs[runIndex].progress.append(AndyProgressStep(id: "step_\(serial)_lookup", label: "Checking the live state", state: .running, at: now))
        runs[runIndex].updatedAt = now

        if simulateLatency { try? await Task.sleep(for: .milliseconds(450)) }
        guard !Task.isCancelled, let currentIndex = runs.firstIndex(where: { $0.id == runID }), runs[currentIndex].status == .running else {
            runTasks[runID] = nil
            return
        }
        let finishedAt = Date()
        let reply = fixtureReply(for: prompt)
        if var list = messages[threadID], let index = list.firstIndex(where: { $0.id == messageID }) {
            list[index].text = reply
            list[index].status = .final
            list[index].at = finishedAt
            messages[threadID] = list
        }
        runs[currentIndex].status = .done
        runs[currentIndex].endedAt = finishedAt
        runs[currentIndex].updatedAt = finishedAt
        runs[currentIndex].resultMessageID = messageID
        for index in runs[currentIndex].progress.indices where runs[currentIndex].progress[index].state == .running {
            runs[currentIndex].progress[index].state = .done
            runs[currentIndex].progress[index].at = finishedAt
        }
        if let threadIndex = threads.firstIndex(where: { $0.id == threadID }) {
            threads[threadIndex].preview = reply.replacingOccurrences(of: "\n", with: " ")
            threads[threadIndex].updatedAt = finishedAt
        }
        runTasks[runID] = nil
        refreshThreadSummary(threadID)
    }

    private func completeApprovalRun(runID: String, threadID: String, messageID: String) async {
        if simulateLatency { try? await Task.sleep(for: .milliseconds(400)) }
        guard !Task.isCancelled, let runIndex = runs.firstIndex(where: { $0.id == runID }), runs[runIndex].status == .running else {
            runTasks[runID] = nil
            return
        }
        let now = Date()
        let reply = "Approved. I will carry out that exact step and report the result here."
        if var list = messages[threadID], let index = list.firstIndex(where: { $0.id == messageID }) {
            list[index].text = reply
            list[index].status = .final
            list[index].at = now
            messages[threadID] = list
        }
        runs[runIndex].status = .done
        runs[runIndex].endedAt = now
        runs[runIndex].updatedAt = now
        runs[runIndex].resultMessageID = messageID
        for index in runs[runIndex].progress.indices where runs[runIndex].progress[index].state == .running {
            runs[runIndex].progress[index].state = .done
            runs[runIndex].progress[index].at = now
        }
        if let threadIndex = threads.firstIndex(where: { $0.id == threadID }) {
            threads[threadIndex].preview = reply
            threads[threadIndex].updatedAt = now
        }
        runTasks[runID] = nil
        refreshThreadSummary(threadID)
    }

    private func fixtureReply(for prompt: String) -> String {
        let lower = prompt.lowercased()
        if lower.contains("attention") || lower.contains("brief") || lower.contains("today") {
            return "**Two things need you today.**\n\n- Review the pending release approval.\n- The overnight backup check passed; no action is needed.\n\nI will follow up when the worker deploy completes."
        }
        return "I checked the current state. Nothing else needs your approval right now, and I will report the next step here."
    }

    @discardableResult
    private func appendMessage(_ text: String, threadID: String, at: Date) -> String {
        serial += 1
        let id = "msg_local_\(serial)"
        let message = AndyMessage(id: id, role: .andy, text: text, at: at, status: .final, runID: nil)
        messages[threadID, default: []].append(message)
        return id
    }

    private func refreshThreadSummary(_ threadID: String) {
        guard let threadIndex = threads.firstIndex(where: { $0.id == threadID }) else { return }
        threads[threadIndex].pendingApprovalCount = runs.filter {
            $0.threadID == threadID && $0.approval?.status == .pending
        }.count
        threads[threadIndex].activeRunID = activeRun(in: threadID)?.id
        if let latest = messages[threadID]?.last(where: { $0.role == .andy && !$0.text.isEmpty }) {
            threads[threadIndex].preview = latest.text.replacingOccurrences(of: "\n", with: " ")
        }
    }

    private func loadFixtures() {
        let now = Date()
        let calendar = Calendar.current
        func ago(minutes: Int) -> Date { calendar.date(byAdding: .minute, value: -minutes, to: now) ?? now }

        connected = true
        fixtureMode = true
        connection = AndyConnection(
            serverName: "Andy",
            host: "andy.example",
            deviceName: "iPhone",
            apiVersion: 1,
            isPreview: true
        )

        let releaseThread = AndyThread(
            id: "thr_release",
            title: "Release readiness",
            preview: "The website change is live. The worker deploy is still pending.",
            updatedAt: ago(minutes: 2),
            pendingApprovalCount: 1,
            activeRunID: "run_waiting"
        )
        let briefThread = AndyThread(
            id: "thr_brief",
            title: "Morning brief",
            preview: "Two things need you today.",
            updatedAt: ago(minutes: 24),
            pendingApprovalCount: 0,
            activeRunID: nil
        )
        let turnThread = AndyThread(
            id: "thr_turn",
            title: "Turn health check",
            preview: "Check why the last turn paused.",
            updatedAt: ago(minutes: 1),
            pendingApprovalCount: 0,
            activeRunID: "run_running"
        )
        let deployThread = AndyThread(
            id: "thr_deploy",
            title: "Worker deploy check",
            preview: "The deploy check timed out before it could confirm the build.",
            updatedAt: ago(minutes: 56),
            pendingApprovalCount: 0,
            activeRunID: nil
        )
        threads = [turnThread, releaseThread, briefThread, deployThread]

        messages = [
            "thr_release": [
                AndyMessage(
                    id: "msg_release_1",
                    role: .owner,
                    text: "Which part of the fix is live?",
                    at: ago(minutes: 9),
                    status: .final,
                    runID: nil
                ),
                AndyMessage(
                    id: "msg_release_2",
                    role: .andy,
                    text: "The website change is live. The worker deploy is still pending, so I have not marked the fix fully live yet.",
                    at: ago(minutes: 8),
                    status: .final,
                    runID: "run_waiting"
                )
            ],
            "thr_brief": [
                AndyMessage(
                    id: "msg_brief_1",
                    role: .owner,
                    text: "What needs attention today?",
                    at: ago(minutes: 28),
                    status: .final,
                    runID: nil
                ),
                AndyMessage(
                    id: "msg_brief_2",
                    role: .andy,
                    text: "**Two things need you today.**\n\n- Review the pending release approval.\n- The overnight backup check passed; no action is needed.\n\nI will follow up when the worker deploy completes.",
                    at: ago(minutes: 24),
                    status: .final,
                    runID: "run_brief"
                )
            ],
            "thr_turn": [
                AndyMessage(
                    id: "msg_turn_1",
                    role: .owner,
                    text: "Check why the last turn paused.",
                    at: ago(minutes: 1),
                    status: .final,
                    runID: nil
                )
            ],
            "thr_deploy": [
                AndyMessage(
                    id: "msg_deploy_1",
                    role: .owner,
                    text: "Verify the worker deploy.",
                    at: ago(minutes: 60),
                    status: .final,
                    runID: nil
                ),
                AndyMessage(
                    id: "msg_deploy_2",
                    role: .andy,
                    text: "The deploy check timed out before it could confirm the worker build. I did not mark the deploy as verified.",
                    at: ago(minutes: 56),
                    status: .failed,
                    runID: "run_failed"
                )
            ]
        ]

        let approval = AndyApproval(
            id: "apr_release",
            runID: "run_waiting",
            threadID: "thr_release",
            revision: 1,
            title: "Merge PR #1234 into development?",
            summary: "Merges the exact tested revision after required checks pass. This does not deploy to production.",
            targetLabel: "lakesidegamedev/example#1234",
            choices: [
                AndyApprovalChoice(id: "approve", label: "Approve", style: .primary, requiresUnlock: true),
                AndyApprovalChoice(id: "reject", label: "Reject", style: .destructive, requiresUnlock: false)
            ],
            status: .pending,
            createdAt: ago(minutes: 7),
            expiresAt: nil
        )

        runs = [
            AndyRun(
                id: "run_running",
                threadID: "thr_turn",
                threadTitle: turnThread.title,
                status: .running,
                title: "Check why the last turn paused",
                startedAt: ago(minutes: 1),
                updatedAt: ago(minutes: 0),
                endedAt: nil,
                resultMessageID: nil,
                errorMessage: nil,
                progress: [
                    AndyProgressStep(id: "step_turn_1", label: "Reading the last turn record", state: .done, at: ago(minutes: 1)),
                    AndyProgressStep(id: "step_turn_2", label: "Checking the worker log", state: .running, at: ago(minutes: 0))
                ],
                approval: nil
            ),
            AndyRun(
                id: "run_waiting",
                threadID: "thr_release",
                threadTitle: releaseThread.title,
                status: .waiting,
                title: "Release readiness check",
                startedAt: ago(minutes: 9),
                updatedAt: ago(minutes: 2),
                endedAt: nil,
                resultMessageID: "msg_release_2",
                errorMessage: nil,
                progress: [
                    AndyProgressStep(id: "step_release_1", label: "Checking which build is live", state: .done, at: ago(minutes: 8)),
                    AndyProgressStep(id: "step_release_2", label: "Comparing the website and worker deploys", state: .done, at: ago(minutes: 7)),
                    AndyProgressStep(id: "step_release_3", label: "Waiting for your decision", state: .running, at: ago(minutes: 2))
                ],
                approval: approval
            ),
            AndyRun(
                id: "run_brief",
                threadID: "thr_brief",
                threadTitle: briefThread.title,
                status: .done,
                title: "Morning brief",
                startedAt: ago(minutes: 28),
                updatedAt: ago(minutes: 24),
                endedAt: ago(minutes: 24),
                resultMessageID: "msg_brief_2",
                errorMessage: nil,
                progress: [
                    AndyProgressStep(id: "step_brief_1", label: "Checked overnight activity", state: .done, at: ago(minutes: 25)),
                    AndyProgressStep(id: "step_brief_2", label: "Answered", state: .done, at: ago(minutes: 24))
                ],
                approval: nil
            ),
            AndyRun(
                id: "run_failed",
                threadID: "thr_deploy",
                threadTitle: deployThread.title,
                status: .failed,
                title: "Verify the worker deploy",
                startedAt: ago(minutes: 60),
                updatedAt: ago(minutes: 56),
                endedAt: ago(minutes: 56),
                resultMessageID: "msg_deploy_2",
                errorMessage: "The deploy check timed out before it could confirm the worker build.",
                progress: [
                    AndyProgressStep(id: "step_deploy_1", label: "Checking the live worker build", state: .failed, at: ago(minutes: 56))
                ],
                approval: nil
            )
        ]

        selectedThreadID = "thr_release"
    }
}
