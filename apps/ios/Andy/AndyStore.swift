import Foundation
import UIKit
import LakesideCore

@MainActor
final class AndyStore: ObservableObject {
    @Published var connected = false
    @Published var connection: AndyConnection?
    @Published var threads: [AndyThread] = []
    @Published var messages: [String: [AndyMessage]] = [:]
    @Published var runs: [AndyRun] = []
    @Published var alerts: [AndyAlert] = []
    @Published var watches: [AndyWatch] = []
    /// The open conversation. Nothing open means the home screen.
    @Published var selectedThreadID: String?
    @Published var panel: AndyPanel?
    /// The run whose approval the review sheet shows.
    @Published private(set) var reviewRunID: String?
    @Published var connectError: String?
    @Published var pairing = false
    @Published var restoring = false
    @Published var lastError: String?
    @Published var focusComposerToken = 0
    /// One message per conversation, sent when the current run finishes.
    @Published var queued: [String: String] = [:]
    /// Conversations where the owner asked to see the desktop inline.
    @Published var desktopThreads: Set<String> = []
    @Published var options = AndyThreadOptions()
    @Published var modelProviders: [AndyModelProvider] = []
    @Published private(set) var modelUse = AndyModelUse.load()
    /// Drafts live apart from the store so typing never redraws the screen.
    let drafts = AndyDrafts()
    @Published var desktopSession: AndyDesktopSession?
    @Published var desktopLoading = false
    @Published var desktopError: String?
    @Published var commands: [AndySlashCommand] = AndySlashCommand.builtIn
    @Published var statusToast: String? = nil
    /// Andy has not answered for several seconds. Short drops never set this.
    @Published private(set) var offline = false
    /// He just came back after a drop the owner saw.
    @Published private(set) var returned = false
    @Published private(set) var effortLevels: [AndyEffortLevel] = []
    @Published var threadsTab = AndyThreadsTab.chats
    /// The next message from Home starts a side chat instead of joining the main one.
    @Published private(set) var fresh = false
    @Published private var marks = AndyReadMarks()
    @Published private(set) var widgets: [AndyWidget] = []
    @Published private(set) var widgetsLoaded = false
    @Published private(set) var refreshingWidgets: Set<String> = []

    private var probe: Task<Void, Never>?
    /// The last event seen of each answer, so a dropped stream carries on there.
    private var lastEvents: [String: String] = [:]
    private var streamRound = 0
    private var away = false
    private var offlineHidden = false
    /// The shown error is only about the connection, so it leaves with it.
    private var errorIsConnection = false
    private var orderTask: Task<Void, Never>?

    private var toastTask: Task<Void, Never>?

    private(set) var fixtureMode = false
    /// The first load is running, so the regular refresh can wait its turn.
    private(set) var loadingOverview = false
    /// A new conversation is drawn before the server has named it. Its view
    /// keeps the first name so nothing is rebuilt when the real one arrives.
    private var viewIDs: [String: String] = [:]
    var simulateLatency = true
    private var runTasks: [String: Task<Void, Never>] = [:]
    private var serial = 0
    private var client: AndyAPIClient?
    private var savedSession: AndySavedSession?
    private var streamingMessageIDs: [String: String] = [:]
    private var pendingDeltas: [String: AndyPendingDelta] = [:]
    private var flushTask: Task<Void, Never>?

    var capabilities: AndyCapabilities { connection?.capabilities ?? AndyCapabilities() }

    var draft: String {
        get { drafts[selectedThreadID] }
        set { drafts[selectedThreadID] = newValue }
    }

    init(fixtures: Bool = false) {
        if fixtures {
            loadFixtures()
            return
        }
        if let saved = AndyCredentialStore.load(), let url = try? ServerOrigin.url(saved.server) {
            savedSession = saved
            client = AndyAPIClient(baseURL: url, token: saved.token)
            restoring = true
        }
    }

    private func message(for error: Error) -> String {
        if let api = error as? AndyAPIError { return api.message }
        return error.localizedDescription
    }

    private func applyMe(_ value: JSONValue, fallbackHost: String) {
        let server = value["server"]
        let device = value["device"]
        let capabilities = value["capabilities"]
        let alertsCapability = capabilities["alerts"]
        connection = AndyConnection(
            serverName: nonempty(server["name"]) ?? "Andy",
            host: fallbackHost,
            deviceName: nonempty(device["name"]) ?? "iPhone",
            apiVersion: Int(server["apiVersion"].number ?? 1),
            isPreview: false,
            alertsEnabled: alertsCapability == .null ? true : alertsCapability.bool,
            capabilities: AndyWire.capabilities(capabilities)
        )
    }

    private func clearSessionState() {
        AndyCache.clear()
        for task in runTasks.values { task.cancel() }
        runTasks = [:]
        streamingMessageIDs = [:]
        savedSession = nil
        client = nil
        AndyCredentialStore.clear()
        connected = false
        connection = nil
        threads = []
        messages = [:]
        runs = []
        alerts = []
        watches = []
        clearScreen()
        desktopSession = nil
        desktopLoading = false
        desktopError = nil
        probe?.cancel()
        probe = nil
        offline = false
        offlineHidden = false
        widgets = []
        widgetsLoaded = false
        fixtureMode = false
        restoring = false
    }

    /// Something the owner asked for did not work, so say so.
    private func failLive(_ error: Error) {
        if error is CancellationError { return }
        if let api = error as? AndyAPIError, api.status == 401 {
            clearSessionState()
            connectError = api.message
            return
        }
        errorIsConnection = Self.isConnection(error)
        lastError = errorIsConnection ? "That did not reach Andy. Check your connection and try again." : message(for: error)
        if errorIsConnection { lostTouch(error) }
    }

    static func isConnection(_ error: Error) -> Bool {
        error is URLError || (error as? AndyAPIError)?.code == "network"
    }

    /// Something in the background did not load. Nothing is shown unless Andy
    /// stays out of reach, and it goes away by itself when he is back.
    private func lostTouch(_ error: Error) {
        if error is CancellationError || away { return }
        if let api = error as? AndyAPIError, api.status == 401 { return failLive(error) }
        guard probe == nil, !fixtureMode else { return }
        probe = Task { [weak self] in
            var attempt = 0
            while !Task.isCancelled {
                attempt += 1
                try? await Task.sleep(for: .seconds(attempt == 1 ? 1.5 : 4))
                guard !Task.isCancelled, let self, let client = self.client else { return }
                do {
                    _ = try await client.me(timeout: 6)
                    self.probe = nil
                    self.backInTouch()
                    return
                } catch {
                    if Task.isCancelled { return }
                    if let api = error as? AndyAPIError, api.status == 401 {
                        self.probe = nil
                        return self.failLive(error)
                    }
                    if attempt >= 2, !self.offlineHidden { self.offline = true }
                }
            }
        }
    }

    private func backInTouch() {
        let seen = offline
        offline = false
        offlineHidden = false
        if errorIsConnection, lastError != nil {
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(4))
                guard let self, self.errorIsConnection else { return }
                self.lastError = nil
            }
        }
        if seen {
            returned = true
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(1.6))
                self?.returned = false
            }
        }
        Task { [weak self] in
            guard let self else { return }
            await self.refreshLiveOverview()
            if let threadID = self.selectedThreadID, self.activeRun(in: threadID) == nil { await self.loadMessages(threadID) }
        }
    }

    /// Leaving the app ends its connections. Closing them first means coming
    /// back is a fresh start instead of a row of errors.
    func stepAway() {
        guard connected, !fixtureMode, !away else { return }
        away = true
        probe?.cancel()
        probe = nil
        stopStreams()
    }

    func comeBack() {
        guard away else { return }
        away = false
        client?.reconnect()
        offline = false
        if errorIsConnection { lastError = nil }
        for run in runs where run.status.isActive && !run.id.hasPrefix("run_pending_") {
            followLiveRun(runID: run.id, threadID: run.threadID)
        }
        Task { [weak self] in
            guard let self else { return }
            await self.refreshLiveOverview()
            if let threadID = self.selectedThreadID, self.activeRun(in: threadID) == nil { await self.loadMessages(threadID) }
        }
    }

    private func stopStreams() {
        streamRound += 1
        for run in runs where run.status.isActive && !run.id.hasPrefix("run_pending_") {
            runTasks[run.id]?.cancel()
            runTasks[run.id] = nil
        }
    }

    func dismissOffline() {
        offlineHidden = true
        offline = false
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

    var activeAlerts: [AndyAlert] {
        alerts.filter { $0.dismissedAt == nil }
    }

    var alertCount: Int { activeAlerts.count }

    var needsYouCount: Int { pendingApprovals.count }

    var runningCount: Int {
        runs.filter { $0.status == .running || $0.status == .queued || $0.status == .stopping }.count
    }

    func restore() async {
        guard restoring, let activeClient = client else {
            restoring = false
            return
        }
        let host = activeClient.baseURL.host ?? "andy"
        if let me = AndyCache.load("me"), let known = AndyCache.load("threads") {
            applyMe(me, fallbackHost: host)
            threads = listed(known)
            loadingOverview = true
            connected = true
            restoring = false
        }
        defer { loadingOverview = false }
        let started = connected
        do {
            async let overview: Void = loadInitial(ready: started)
            let me = try await activeClient.me()
            AndyCache.save("me", me)
            applyMe(me, fallbackHost: host)
            loadingOverview = true
            if !started { connected = true }
            fixtureMode = false
            restoring = false
            await overview
            if !started { await loadInitial() }
        } catch {
            restoring = false
            if let api = error as? AndyAPIError, api.status == 401 {
                clearSessionState()
                connectError = api.message
            } else if started {
                lostTouch(error)
            } else {
                lastError = message(for: error)
            }
        }
    }

    func connect(server: String, code: String) async {
        connectError = nil
        lastError = nil
        let trimmedServer = server.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
        let baseURL: URL
        do {
            baseURL = try ServerOrigin.url(trimmedServer)
        } catch {
            connectError = "Enter an HTTPS address for your Andy server."
            return
        }
        guard !trimmedCode.isEmpty else {
            connectError = "Enter the pairing code from your server."
            return
        }
        pairing = true
        defer { pairing = false }
        do {
            let device = UIDevice.current
            let appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"
            let paired = try await AndyAPIClient.pair(
                server: baseURL,
                code: trimmedCode,
                deviceName: device.name,
                deviceModel: device.model,
                appVersion: appVersion
            )
            guard let token = nonempty(paired["token"]) else {
                throw AndyAPIError(status: 502, code: "invalid_response", message: "Andy did not issue a device token.", retryable: false)
            }
            let newClient = AndyAPIClient(baseURL: baseURL, token: token)
            let me = try await newClient.me()
            AndyCredentialStore.save(server: baseURL.absoluteString, token: token)
            savedSession = AndySavedSession(server: baseURL.absoluteString, token: token)
            client = newClient
            clearLiveData()
            fixtureMode = false
            applyMe(me, fallbackHost: baseURL.host ?? "andy")
            AndyCache.save("me", me)
            loadingOverview = true
            defer { loadingOverview = false }
            connected = true
            await loadInitial()
        } catch {
            connectError = message(for: error)
        }
    }

    #if DEBUG
    func openPreview() {
        loadFixtures()
    }
    #endif

    func disconnect() async {
        if !fixtureMode, let client {
            _ = try? await client.revoke()
        }
        clearSessionState()
        connectError = nil
        lastError = nil
    }

    func clearError() {
        lastError = nil
        errorIsConnection = false
    }

    private func clearLiveData() {
        for task in runTasks.values { task.cancel() }
        runTasks = [:]
        streamingMessageIDs = [:]
        threads = []
        messages = [:]
        runs = []
        alerts = []
        watches = []
        clearScreen()
    }

    private func clearScreen() {
        flushTask?.cancel()
        flushTask = nil
        pendingDeltas = [:]
        selectedThreadID = nil
        panel = nil
        queued = [:]
        desktopThreads = []
        options = AndyThreadOptions()
        drafts.clear()
    }

    /// Home doubles as the new conversation: the first message creates it.
    func goHome(compose: Bool = false, fresh: Bool = false) {
        if let id = selectedThreadID { marks.read(id) }
        self.fresh = fresh
        selectedThreadID = nil
        panel = nil
        if compose { focusComposerToken += 1 }
    }

    func createThread() {
        guard connected else { return }
        goHome(compose: true, fresh: true)
    }

    private func createFixtureThread() {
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
        applyFixtureOptions(to: id)
        selectedThreadID = id
        panel = nil
    }

    private func applyFixtureOptions(to id: String) {
        guard let index = threads.firstIndex(where: { $0.id == id }) else { return }
        threads[index].model = options.model
        threads[index].effort = options.effort
        threads[index].fullAccess = options.fullAccess
        options = AndyThreadOptions()
    }

    private func createLiveThread(title: String, select: Bool) async -> String? {
        guard let client else { return nil }
        do {
            let chosen = options
            let value = try await client.createThread(title: title, fullAccess: chosen.fullAccess && capabilities.fullAccess)
            guard let thread = AndyWire.thread(value) else {
                throw AndyAPIError(status: 502, code: "invalid_response", message: "Andy returned an unexpected conversation.", retryable: false)
            }
            if let index = threads.firstIndex(where: { $0.id == thread.id }) {
                threads[index] = thread
            } else {
                threads.insert(thread, at: 0)
            }
            messages[thread.id] = messages[thread.id] ?? []
            var settings: [String: JSONValue] = [:]
            if let model = chosen.model { settings["model"] = .string(model) }
            if let effort = chosen.effort { settings["effort"] = .string(effort.rawValue) }
            await saveSettings(settings, threadID: thread.id)
            options = AndyThreadOptions()
            fresh = false
            if select {
                selectedThreadID = thread.id
                panel = nil
            }
            return thread.id
        } catch {
            failLive(error)
            return nil
        }
    }

    func openThread(_ id: String) {
        guard threads.contains(where: { $0.id == id }) else { return }
        if let id = selectedThreadID { marks.read(id) }
        marks.read(id)
        fresh = false
        selectedThreadID = id
        panel = nil
        guard !fixtureMode else { return }
        Task { [weak self] in
            guard let self else { return }
            await self.loadMessages(id)
            if let run = self.activeRun(in: id), self.runTasks[run.id] == nil {
                self.followLiveRun(runID: run.id, threadID: id)
            }
        }
    }

    /// Opens a run where the owner can act on it. Studio approvals belong to a
    /// chat that is not in the list, so those open as a sheet.
    func openRun(_ run: AndyRun) {
        if threads.contains(where: { $0.id == run.threadID && !$0.archived }), run.threadID != Self.studioApprovals {
            openThread(run.threadID)
        } else {
            reviewRunID = run.id
            panel = .review
        }
    }

    func review(_ approval: AndyApproval) {
        guard let run = runs.first(where: { $0.id == approval.runID }) else { return }
        openRun(run)
    }

    private static let studioApprovals = "thr_studio_approvals"

    var reviewedRun: AndyRun? {
        runs.first { $0.id == reviewRunID }
    }

    func activeRun(in threadID: String) -> AndyRun? {
        runs.first { $0.threadID == threadID && $0.status.isActive }
    }

    func run(for message: AndyMessage) -> AndyRun? {
        guard let runID = message.runID else { return nil }
        return runs.first { $0.id == runID }
    }

    func childThreads(of parentID: String) -> [AndyThread] {
        threads
            .filter { !$0.archived && $0.parentThreadID == parentID }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    func parentThread(of thread: AndyThread) -> AndyThread? {
        guard let parentID = thread.parentThreadID else { return nil }
        return threads.first { $0.id == parentID }
    }

    var mainThread: AndyThread? { threads.first { $0.main && !$0.archived } }

    func sideThread(_ card: String) -> AndyThread? { threads.first { $0.card == card && !$0.archived } }

    func isNew(_ thread: AndyThread) -> Bool {
        thread.id != selectedThreadID && activeRun(in: thread.id) == nil && marks.isNew(thread.id, thread.updatedAt)
    }

    /// Starts the thread behind an offer. The offer itself turns into the live card.
    func startSideThread(card: String, title: String, goal: String, effort: AndyEffort?, named: Bool) async throws {
        guard let parentID = selectedThreadID else { return }
        if fixtureMode {
            serial += 1
            var thread = AndyThread(id: "thr_side_\(serial)", title: title, preview: goal, updatedAt: Date(), parentThreadID: parentID)
            thread.card = card
            upsertThread(thread)
            return
        }
        guard let client else { return }
        let value = try await client.startSideThread(parentID: parentID, card: card, title: title, goal: goal, effort: effort?.rawValue, named: named)
        guard let thread = AndyWire.thread(value["thread"]) else { return }
        upsertThread(thread)
        if let run = AndyWire.run(value["run"]) {
            upsertRun(run)
            followLiveRun(runID: run.id, threadID: thread.id)
        }
    }

    private func refreshMain() async {
        guard capabilities.mainChat, !fixtureMode, mainThread == nil, let client,
              let value = try? await client.mainThread(), let thread = AndyWire.thread(value) else { return }
        upsertThread(thread)
    }

    /// A finished job can rename its conversation, open a side thread or report to the main chat a moment later.
    private func catchUp(after threadID: String) {
        guard capabilities.mainChat, !fixtureMode else { return }
        Task { [weak self] in
            for wait in [1.5, 5] {
                try? await Task.sleep(for: .seconds(wait))
                guard let self, let client = self.client, let value = try? await client.threads(limit: 50) else { return }
                for thread in self.listed(value) { self.upsertThread(thread) }
                await self.refreshWatches()
                await self.refreshRuns()
                if let main = self.mainThread, self.selectedThreadID == main.id, threadID != main.id, self.activeRun(in: main.id) == nil {
                    await self.loadMessages(main.id)
                }
            }
        }
    }

    var rootThreads: [AndyThread] {
        let ids = Set(threads.filter { !$0.archived }.map(\.id))
        return threads
            .filter { !$0.archived && ($0.parentThreadID == nil || !ids.contains($0.parentThreadID ?? "")) }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    /// Threads worth one tap from the header: moving, waiting, or this one.
    func railThreads(current: String) -> [AndyThread] {
        threads.filter { !$0.archived && ($0.id == current || $0.main || activeRun(in: $0.id) != nil) }
            .sorted { $0.main != $1.main ? $0.main : $0.title < $1.title }
    }

    func refreshAll() async {
        guard !fixtureMode else { return }
        await refreshLiveOverview()
        await refreshAlerts()
    }

    func showToast(_ message: String) {
        statusToast = message
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.4))
            guard !Task.isCancelled else { return }
            self?.statusToast = nil
        }
    }

    private func upsertThread(_ thread: AndyThread) {
        if let index = threads.firstIndex(where: { $0.id == thread.id }) {
            threads[index] = thread
        } else {
            threads.insert(thread, at: 0)
        }
        threads.sort { $0.updatedAt > $1.updatedAt }
        if let parentID = thread.parentThreadID,
           let parentIdx = threads.firstIndex(where: { $0.id == parentID }) {
            threads[parentIdx].childThreadCount = childThreads(of: parentID).count
        }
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

    var canMessagePlayers: Bool { client == nil || capabilities.playerMessages }
    var sentNotes: [String] { UserDefaults.standard.stringArray(forKey: "andy-sent-notes") ?? [] }

    func sendNote(_ note: AndyPlayerNote, text: String) async throws {
        // Preview only.
        guard let client else { return }
        try await client.messagePlayer(note.to, text: text, threadID: selectedThreadID, key: note.key)
        UserDefaults.standard.set(Array((sentNotes + [note.key]).suffix(200)), forKey: "andy-sent-notes")
    }

    func send(_ text: String, attachments: [String] = [], voice: Bool = false) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard connected, !trimmed.isEmpty || !attachments.isEmpty else { return }
        if trimmed.hasPrefix("/") && attachments.isEmpty && !voice {
            await runCommand(trimmed)
            return
        }
        countModelUse()
        if selectedThreadID == nil, !fresh, capabilities.mainChat {
            await refreshMain()
            if let main = mainThread, attachments.isEmpty || activeRun(in: main.id) == nil {
                let chosen = options
                options = AndyThreadOptions()
                openThread(main.id)
                if let effort = chosen.effort { setEffort(effort) }
                if let model = chosen.model { setModel(model) }
                if chosen.fullAccess { setFullAccess(true) }
                if activeRun(in: main.id) != nil {
                    await steer(trimmed, threadID: main.id)
                    return
                }
            }
        }
        if fixtureMode {
            await sendFixture(trimmed)
        } else {
            await sendLive(trimmed, attachments: attachments, voice: voice)
        }
    }

    /// Passes guidance to the run in progress. Falls back to queueing it as the
    /// next message when the run cannot take it, so nothing typed is lost.
    @discardableResult
    func steer(_ text: String, threadID: String) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let run = activeRun(in: threadID) else { return false }
        if fixtureMode {
            await runFixtureCommand("/steer \(trimmed)")
            return true
        }
        guard capabilities.steer, !run.id.hasPrefix("run_pending_"), let client else {
            queueNext(trimmed, threadID: threadID)
            return true
        }
        do {
            _ = try await client.steerRun(runID: run.id, text: trimmed)
            showToast("Andy has it")
            return true
        } catch {
            if let api = error as? AndyAPIError, api.status == 401 {
                failLive(error)
                return false
            }
            if activeRun(in: threadID) == nil {
                await deliver(trimmed, threadID: threadID)
            } else {
                queueNext(trimmed, threadID: threadID)
            }
            return true
        }
    }

    func queueNext(_ text: String, threadID: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if let waiting = queued[threadID], !waiting.isEmpty {
            queued[threadID] = waiting + "\n" + trimmed
        } else {
            queued[threadID] = trimmed
        }
    }

    /// Sends the waiting message once its conversation is free.
    private func releaseQueued(threadID: String) {
        guard queued[threadID] != nil, activeRun(in: threadID) == nil else { return }
        Task { [weak self] in
            // The server closes the finished run a moment after telling us.
            try? await Task.sleep(for: .milliseconds(400))
            guard let self, self.activeRun(in: threadID) == nil, let text = self.queued.removeValue(forKey: threadID) else { return }
            await self.deliver(text, threadID: threadID)
        }
    }

    /// Stopping a run hands the waiting message back instead of sending it.
    private func returnQueued(threadID: String) {
        guard let text = queued.removeValue(forKey: threadID) else { return }
        drafts[threadID] = drafts[threadID].isEmpty ? text : drafts[threadID] + "\n" + text
    }

    private func deliver(_ text: String, threadID: String) async {
        if fixtureMode {
            guard selectedThreadID == threadID else { return }
            await sendFixture(text)
        } else {
            await sendLive(text, to: threadID)
        }
    }

    // MARK: - Conversation settings

    func setFullAccess(_ on: Bool) {
        guard let threadID = selectedThreadID, let index = threads.firstIndex(where: { $0.id == threadID }) else {
            options.fullAccess = on
            return
        }
        let before = threads[index].fullAccess
        threads[index].fullAccess = on
        guard !fixtureMode, let client else { return }
        Task { [weak self] in
            do {
                _ = try await client.patchThread(threadID: threadID, fullAccess: on)
            } catch {
                guard let self else { return }
                if let index = self.threads.firstIndex(where: { $0.id == threadID }) { self.threads[index].fullAccess = before }
                self.failLive(error)
            }
        }
    }

    var fullAccess: Bool { currentThread?.fullAccess ?? options.fullAccess }
    var chosenModel: String? { currentThread.map(\.model) ?? options.model }
    var chosenEffort: AndyEffort? { currentThread.map(\.effort) ?? options.effort }

    func setModel(_ model: String?) {
        guard let threadID = selectedThreadID else {
            options.model = model
            return
        }
        if let index = threads.firstIndex(where: { $0.id == threadID }) {
            threads[index].model = model
            threads[index].provider = nil
        }
        Task { [weak self] in await self?.saveSettings(["model": model.map { .string($0) } ?? .null], threadID: threadID) }
    }

    func setEffort(_ effort: AndyEffort?) {
        guard let threadID = selectedThreadID else {
            options.effort = effort
            return
        }
        if let index = threads.firstIndex(where: { $0.id == threadID }) { threads[index].effort = effort }
        Task { [weak self] in await self?.saveSettings(["effort": .string(effort?.rawValue ?? "auto")], threadID: threadID) }
    }

    private func saveSettings(_ settings: [String: JSONValue], threadID: String) async {
        guard !settings.isEmpty, !fixtureMode, let client else { return }
        do {
            let value = try await client.patchThread(threadID: threadID, extra: settings)
            if let updated = AndyWire.thread(value) { upsertThread(updated) }
        } catch {
            failLive(error)
        }
    }

    func loadModels() async {
        guard connected else { return }
        if fixtureMode {
            modelProviders = [
                AndyModelProvider(id: "ollama-cloud", name: "Ollama Cloud", models: ["deepseek-v4.1-flash:1214", "glm-5.2"]),
                AndyModelProvider(id: "opencode-go", name: "OpenCode Go", models: ["claude-haiku-5-5", "grok-4.7"]),
                AndyModelProvider(id: "openai-codex", name: "ChatGPT", models: ["gpt-6-luna"]),
                AndyModelProvider(id: "antigravity", name: "Antigravity", models: ["gemini-4-hydrogen", "gemini-helium", "gemini-neon", "gemini-carbon", "gemini-4-hydrogen-lite", "gemini-argon"])
            ]
            effortLevels = AndyEffort.allCases.map { AndyEffortLevel(level: $0, model: $0.burns ? "gemini-4-hydrogen" : "deepseek-v4.1-flash:1214") }
            return
        }
        guard let client, let value = try? await client.models() else { return }
        effortLevels = value["levels"].array.compactMap { row in
            AndyEffort(rawValue: row["id"].string).map { AndyEffortLevel(level: $0, model: nonempty(row["model"]) ?? value["current"]["model"].string) }
        }
        modelProviders = value["providers"].array.compactMap { row in
            guard let id = nonempty(row["slug"]) else { return nil }
            let models = row["models"].array.compactMap { nonempty($0) }
            return models.isEmpty ? nil : AndyModelProvider(id: id, name: nonempty(row["name"]) ?? id, models: models)
        }
    }

    /// The chosen model as "provider/model", or without a provider when the
    /// server only knows the model.
    private var chosenModelValue: String? {
        guard let model = chosenModel else { return nil }
        guard let provider = currentThread?.provider, !model.hasPrefix(provider + "/") else { return model }
        return "\(provider)/\(model)"
    }

    func isChosen(_ value: String?) -> Bool {
        guard let chosen = chosenModelValue else { return value == nil }
        guard let value else { return false }
        return value == chosen || (currentThread?.provider == nil && value.hasSuffix("/" + chosen))
    }

    private func countModelUse() {
        guard let value = chosenModelValue else { return }
        modelUse.record(value)
        if !fixtureMode { modelUse.save() }
    }

    func uploadPhoto(_ data: Data) async throws -> String {
        if fixtureMode { return "med_fixture" }
        guard let client else {
            throw AndyAPIError(status: 0, code: "network", message: "Connect to Andy first.", retryable: true)
        }
        return try await client.uploadPhoto(data)
    }

    func speech(_ text: String, voice: String, speed: Double) async throws -> Data {
        guard !fixtureMode, capabilities.speech, let client else {
            throw AndyAPIError(status: 503, code: "speech_unavailable", message: "Andy's voice is unavailable.", retryable: true)
        }
        return try await client.speech(text, voice: voice, speed: speed)
    }

    // MARK: - Desktop

    func openDesktop() {
        if let selectedThreadID, panel == nil {
            desktopThreads.insert(selectedThreadID)
        } else {
            panel = .desktop
        }
    }

    /// The desktop shows inside a conversation while Andy is using it there, or
    /// when the owner asked to see it.
    func showsDesktop(in threadID: String) -> Bool {
        desktopThreads.contains(threadID) || usesDesktop(threadID)
    }

    func usesDesktop(_ threadID: String) -> Bool {
        guard let run = activeRun(in: threadID) else { return false }
        return run.progress.contains { $0.label.lowercased().contains("desktop") }
    }

    func runCommand(_ rawInput: String) async {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard connected, trimmed.hasPrefix("/") else { return }
        if fixtureMode {
            await runFixtureCommand(trimmed)
        } else {
            await runLiveCommand(trimmed)
        }
    }

    func createSubThread(
        from parentID: String,
        title: String,
        copyHistory: Bool = false,
        prompt: String? = nil
    ) async {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let finalTitle = cleanTitle.isEmpty ? (copyHistory ? "Branched thread" : "New sub-thread") : cleanTitle
        if fixtureMode {
            serial += 1
            let childID = "thr_sub_\(serial)"
            let now = Date()
            let child = AndyThread(
                id: childID,
                title: finalTitle,
                preview: prompt ?? (copyHistory ? "Branched conversation" : "Sub-thread ready."),
                updatedAt: now,
                pendingApprovalCount: 0,
                activeRunID: nil,
                parentThreadID: parentID,
                childThreadCount: 0
            )
            upsertThread(child)
            messages[childID] = copyHistory ? (messages[parentID] ?? []) : []
            let noteText = (copyHistory ? "Branched thread" : "Opened sub-thread") + ": **\(finalTitle)**"
            _ = appendMessage(noteText, threadID: parentID, at: now)
            selectedThreadID = childID
            panel = nil
            showToast("Opened \(finalTitle)")
            if let prompt, !prompt.isEmpty {
                await send(prompt)
            }
            return
        }
        guard let client else { return }
        lastError = nil
        do {
            let value = try await client.forkThread(
                threadID: parentID,
                title: finalTitle,
                copyHistory: copyHistory,
                prompt: prompt
            )
            if let parentMsg = AndyWire.message(value["parentMessage"]) {
                upsertMessage(parentMsg, threadID: parentID)
            }
            if let child = AndyWire.thread(value["thread"]) {
                upsertThread(child)
                selectedThreadID = child.id
                panel = nil
                if copyHistory {
                    await loadMessages(child.id)
                } else {
                    messages[child.id] = messages[child.id] ?? []
                }
                if let owner = AndyWire.message(value["message"]) {
                    upsertMessage(owner, threadID: child.id)
                }
                if let run = AndyWire.run(value["run"]) {
                    upsertRun(run)
                    refreshThreadSummary(child.id)
                    followLiveRun(runID: run.id, threadID: child.id)
                }
                showToast("Opened \(child.title)")
            }
        } catch {
            failLive(error)
        }
    }

    func archiveThread(_ threadID: String) async {
        if fixtureMode {
            if let idx = threads.firstIndex(where: { $0.id == threadID }) {
                threads[idx].archived = true
            }
            if selectedThreadID == threadID {
                selectedThreadID = nil
            }
            showToast("Archived conversation")
            return
        }
        guard let client else { return }
        do {
            _ = try await client.patchThread(threadID: threadID, archived: true)
            drafts[threadID] = ""
            threads.removeAll { $0.id == threadID }
            if selectedThreadID == threadID {
                selectedThreadID = nil
            }
            showToast("Archived conversation")
        } catch {
            failLive(error)
        }
    }

    private func parseSlash(_ raw: String) -> (cmd: String, args: String) {
        let stripped = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard stripped.hasPrefix("/") else { return ("", "") }
        let body = stripped.dropFirst()
        if let space = body.firstIndex(of: " ") {
            let cmd = String(body[..<space]).lowercased()
            let args = String(body[body.index(after: space)...]).trimmingCharacters(in: .whitespacesAndNewlines)
            return (cmd, args)
        }
        return (String(body).lowercased(), "")
    }

    private func runFixtureCommand(_ raw: String) async {
        guard let threadID = selectedThreadID,
              let threadIdx = threads.firstIndex(where: { $0.id == threadID }) else { return }
        let (cmd, args) = parseSlash(raw)
        let now = Date()
        switch cmd {
        case "desktop":
            if args.isEmpty {
                openDesktop()
                return
            }
            await sendFixture("Open \(args) on the live desktop and screenshot it.")
        case "new":
            createFixtureThread()
            if !args.isEmpty, let idx = threads.firstIndex(where: { $0.id == selectedThreadID }) {
                threads[idx].title = args
            }
            showToast("Started new conversation")
        case "thread":
            await createSubThread(from: threadID, title: args.isEmpty ? "New sub-thread" : args, copyHistory: false)
        case "fork":
            await createSubThread(from: threadID, title: args.isEmpty ? "\(threads[threadIdx].title) branch" : args, copyHistory: true)
        case "title":
            if !args.isEmpty {
                threads[threadIdx].title = args
                _ = appendMessage("Renamed conversation to **\(args)**.", threadID: threadID, at: now)
            }
        case "model":
            if args.isEmpty {
                _ = appendMessage("Current model: `\(threads[threadIdx].model ?? "deepseek-v4.1-flash:1214")`.", threadID: threadID, at: now)
            } else if args.lowercased() == "reset" {
                threads[threadIdx].model = nil
                threads[threadIdx].provider = nil
                _ = appendMessage("Reset this thread to Andy's default model.", threadID: threadID, at: now)
            } else {
                threads[threadIdx].model = args
                _ = appendMessage("Switched this thread to **\(args)**.", threadID: threadID, at: now)
            }
        case "reasoning":
            if args.lowercased() == "reset" {
                threads[threadIdx].reasoningEffort = nil
                _ = appendMessage("Reset reasoning effort to default.", threadID: threadID, at: now)
            } else if !args.isEmpty {
                threads[threadIdx].reasoningEffort = args.lowercased()
                _ = appendMessage("Set reasoning effort to **\(args.lowercased())**.", threadID: threadID, at: now)
            }
        case "goal":
            let lower = args.lowercased()
            if lower.isEmpty || lower == "status" {
                if let g = threads[threadIdx].goal {
                    _ = appendMessage("**Goal Mode (\(g.status.title))** · Turn \(g.turnsUsed)/\(g.maxTurns)\n\n\(g.objective)", threadID: threadID, at: now)
                } else {
                    _ = appendMessage("No active goal on this thread. Start one with `/goal <objective>`.", threadID: threadID, at: now)
                }
            } else if lower == "pause" {
                threads[threadIdx].goal?.status = .paused
                showToast("Paused Goal Mode")
            } else if lower == "resume" {
                threads[threadIdx].goal?.status = .active
                showToast("Resumed Goal Mode")
            } else if lower == "clear" {
                threads[threadIdx].goal = nil
                showToast("Cleared Goal Mode")
            } else {
                threads[threadIdx].goal = AndyGoal(
                    threadID: threadID,
                    objective: args,
                    status: .active,
                    turnsUsed: 1,
                    maxTurns: 10,
                    subgoals: [],
                    lastSummary: "",
                    updatedAt: now
                )
                showToast("Goal Mode started")
                await sendFixture("/goal \(args)")
            }
        case "subgoal":
            if !args.isEmpty, threads[threadIdx].goal != nil {
                serial += 1
                threads[threadIdx].goal?.subgoals.append(AndySubgoal(id: "sg_\(serial)", text: args, done: false))
                _ = appendMessage("Added goal criterion: **\(args)**", threadID: threadID, at: now)
            }
        case "steer":
            if let run = activeRun(in: threadID), !args.isEmpty,
               let runIdx = runs.firstIndex(where: { $0.id == run.id }) {
                serial += 1
                runs[runIdx].progress.append(AndyProgressStep(id: "step_steer_\(serial)", label: "Steered: \(args)", state: .done, at: now))
                showToast("Steered active run")
            }
        case "stop":
            if let run = activeRun(in: threadID) {
                stopFixture(runID: run.id)
                threads[threadIdx].goal?.status = .paused
            }
        case "help":
            let text = commands.prefix(12).map { "- `\($0.usage)` \($0.description)" }.joined(separator: "\n")
            _ = appendMessage("**Andy Native Slash Commands**\n\n\(text)", threadID: threadID, at: now)
        case "status", "usage", "jobs", "tools":
            _ = appendMessage("**\(cmd.capitalized)**\n- Thread: **\(threads[threadIdx].title)**\n- Model: `\(threads[threadIdx].model ?? "deepseek-v4.1-flash:1214")` · Reasoning: `\(threads[threadIdx].reasoningEffort ?? "medium")`", threadID: threadID, at: now)
        default:
            await sendFixture(raw)
        }
    }

    private func runLiveCommand(_ raw: String) async {
        guard let activeClient = client else { return }
        var threadID = selectedThreadID
        if threadID == nil || currentThread == nil {
            threadID = await createLiveThread(title: "New conversation", select: true)
        }
        guard let threadID else { return }
        lastError = nil
        do {
            let value = try await activeClient.executeCommand(threadID: threadID, input: raw)
            let action = nonempty(value["action"])
            if let summary = nonempty(value["summary"]) {
                showToast(summary)
            }
            if let parentMsg = AndyWire.message(value["parentMessage"]) {
                upsertMessage(parentMsg, threadID: threadID)
            }
            var targetThreadID = threadID
            if let updatedThread = AndyWire.thread(value["thread"]) {
                upsertThread(updatedThread)
                if action == "switch_thread" {
                    targetThreadID = updatedThread.id
                    selectedThreadID = updatedThread.id
                    panel = nil
                    await loadMessages(updatedThread.id)
                } else if action == "archived_thread" {
                    threads.removeAll { $0.id == updatedThread.id }
                    selectedThreadID = nil
                }
            }
            if let ownerMsg = AndyWire.message(value["ownerMessage"]) {
                upsertMessage(ownerMsg, threadID: targetThreadID)
            }
            if let replyMsg = AndyWire.message(value["message"]) {
                upsertMessage(replyMsg, threadID: targetThreadID)
            }
            if let run = AndyWire.run(value["run"]) {
                upsertRun(run)
                refreshThreadSummary(run.threadID)
                if run.status.isActive && runTasks[run.id] == nil {
                    followLiveRun(runID: run.id, threadID: run.threadID)
                }
            }
            if action == "open_desktop" {
                openDesktop()
            } else if action == "reload_messages" {
                await loadMessages(targetThreadID)
            }
        } catch {
            failLive(error)
        }
    }

    private func sendFixture(_ trimmed: String) async {
        if selectedThreadID == nil {
            createFixtureThread()
            if let index = threads.firstIndex(where: { $0.id == selectedThreadID }) {
                threads[index].title = String(trimmed.prefix(60))
            }
        }
        guard let threadID = selectedThreadID else { return }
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

        if simulateLatency {
            runTasks[runID] = Task { [weak self] in
                guard let self else { return }
                await self.completeFixtureRun(runID: runID, threadID: threadID, messageID: replyID, prompt: trimmed)
            }
        } else {
            await completeFixtureRun(runID: runID, threadID: threadID, messageID: replyID, prompt: trimmed)
        }
    }

    /// The server has not yet said how much work this message needs.
    /// The model with the work: the one the server named, or the one its level stands for.
    func model(for run: AndyRun) -> String? {
        if let named = run.route?.model { return named }
        if let chosen = threads.first(where: { $0.id == run.threadID })?.model { return chosen }
        return run.route.flatMap { route in effortLevels.first { $0.level == route.level }?.model }.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// A tapped name, as it was sent with the reply that holds it.
    func name(at link: URL) -> AndyName? {
        messages.values.lazy.flatMap { $0 }.flatMap(\.names).first { $0.link == link }
    }

    func isDeciding(_ run: AndyRun) -> Bool {
        run.route == nil && (run.status == .queued || run.status == .running) && (fixtureMode || run.id.hasPrefix("run_pending_"))
    }

    func viewID(_ threadID: String) -> String { viewIDs[threadID] ?? threadID }

    /// Puts a new conversation on screen the moment it is sent.
    private func showPlaceholder(title: String, text: String) -> String {
        serial += 1
        let id = "thr_pending_\(serial)"
        let now = Date()
        var thread = AndyThread(id: id, title: title, preview: String(text.prefix(120)), updatedAt: now)
        thread.model = options.model
        thread.effort = options.effort
        thread.fullAccess = options.fullAccess
        threads.insert(thread, at: 0)
        messages[id] = [AndyMessage(id: "msg_first_\(serial)", role: .owner, text: text.isEmpty ? "Sending a photo" : text, at: now, status: .final)]
        runs.insert(AndyRun(
            id: "run_pending_new_\(serial)", threadID: id, threadTitle: title, status: .queued, title: title,
            startedAt: now, updatedAt: now,
            progress: [AndyProgressStep(id: "step_opt_new_\(serial)", label: "Thinking", state: .running, at: now)]
        ), at: 0)
        selectedThreadID = id
        panel = nil
        return id
    }

    /// Swaps in the real conversation, or takes the placeholder away.
    private func finishPlaceholder(_ placeholder: String, threadID: String?) {
        let watching = selectedThreadID == placeholder
        if let threadID {
            viewIDs[threadID] = placeholder
            if !drafts[placeholder].isEmpty { drafts[threadID] = drafts[placeholder] }
        }
        if watching { selectedThreadID = threadID }
        drafts[placeholder] = ""
        messages[placeholder] = nil
        runs.removeAll { $0.threadID == placeholder }
        threads.removeAll { $0.id == placeholder }
    }

    private func sendLive(_ trimmed: String, to target: String? = nil, attachments: [String] = [], voice: Bool = false) async {
        guard let activeClient = client else { return }
        var threadID = target ?? selectedThreadID
        if target == nil, threadID == nil || currentThread == nil {
            let title = trimmed.isEmpty ? "Photo" : String(trimmed.prefix(60))
            // Voice follows the conversation by name, so it waits for the real one.
            let placeholder = voice ? nil : showPlaceholder(title: title, text: trimmed)
            threadID = await createLiveThread(title: title, select: placeholder == nil)
            if let placeholder { finishPlaceholder(placeholder, threadID: threadID) }
            if threadID == nil {
                if drafts[nil].isEmpty { drafts[nil] = trimmed }
                return
            }
        }
        guard let threadID else { return }
        guard activeRun(in: threadID) == nil else {
            queueNext(trimmed, threadID: threadID)
            return
        }
        lastError = nil

        // Optimistic insertion eliminates round-trip dead air after tapping Send.
        let now = Date()
        serial += 1
        let optimisticOwnerID = "msg_pending_\(serial)"
        let optimisticRunID = "run_pending_\(serial)"
        let optimisticStepID = "step_opt_\(serial)"
        let threadTitle = threads.first(where: { $0.id == threadID })?.title ?? "New conversation"
        let optimisticOwner = AndyMessage(
            id: optimisticOwnerID,
            role: .owner,
            text: trimmed.isEmpty ? "Sending a photo" : trimmed,
            at: now,
            status: .final,
            runID: optimisticRunID
        )
        var initialList = messages[threadID] ?? []
        initialList.append(optimisticOwner)
        messages[threadID] = initialList

        let optimisticRun = AndyRun(
            id: optimisticRunID,
            threadID: threadID,
            threadTitle: threadTitle,
            status: .queued,
            title: trimmed.isEmpty ? "Look at a photo" : String(trimmed.prefix(80)),
            startedAt: now,
            updatedAt: now,
            endedAt: nil,
            resultMessageID: nil,
            errorMessage: nil,
            progress: [
                AndyProgressStep(id: optimisticStepID, label: "Thinking", state: .running, at: now)
            ],
            approval: nil
        )
        upsertRun(optimisticRun)
        if let threadIndex = threads.firstIndex(where: { $0.id == threadID }) {
            if threads[threadIndex].title == "New conversation" || threads[threadIndex].title.isEmpty {
                threads[threadIndex].title = trimmed.isEmpty ? "Photo" : String(trimmed.prefix(60))
            }
            threads[threadIndex].preview = String(trimmed.prefix(120))
            threads[threadIndex].updatedAt = now
        }
        refreshThreadSummary(threadID)

        do {
            let response = try await activeClient.sendMessage(threadID: threadID, text: trimmed, attachments: attachments, voice: voice)
            guard let owner = AndyWire.message(response["message"]),
                  var run = AndyWire.run(response["run"]) else {
                rollbackOptimisticSend(
                    threadID: threadID,
                    ownerID: optimisticOwnerID,
                    runID: optimisticRunID,
                    restoreDraft: trimmed
                )
                lastError = "Andy returned an unexpected response."
                return
            }
            var list = messages[threadID] ?? []
            if let idx = list.firstIndex(where: { $0.id == optimisticOwnerID }) {
                list[idx] = owner
            } else if !list.contains(where: { $0.id == owner.id }) {
                list.append(owner)
            }
            messages[threadID] = list

            let wasStopping = runs.first(where: { $0.id == optimisticRunID })?.status == .stopping
            runs.removeAll { $0.id == optimisticRunID }
            if run.progress.isEmpty && run.status.isActive {
                run.progress = [
                    AndyProgressStep(id: optimisticStepID, label: "Thinking", state: .running, at: now)
                ]
            }
            upsertRun(run)
            if let threadIndex = threads.firstIndex(where: { $0.id == threadID }) {
                if threads[threadIndex].title == "New conversation" || threads[threadIndex].title.isEmpty {
                    threads[threadIndex].title = trimmed.isEmpty ? "Photo" : String(trimmed.prefix(60))
                }
                threads[threadIndex].preview = String(trimmed.prefix(120))
                threads[threadIndex].updatedAt = Date()
            }
            refreshThreadSummary(threadID)
            followLiveRun(runID: run.id, threadID: threadID)
            if wasStopping {
                await stopLive(runID: run.id)
            }
        } catch {
            rollbackOptimisticSend(
                threadID: threadID,
                ownerID: optimisticOwnerID,
                runID: optimisticRunID,
                restoreDraft: trimmed
            )
            failLive(error)
        }
    }

    private func rollbackOptimisticSend(threadID: String, ownerID: String, runID: String, restoreDraft: String) {
        if var list = messages[threadID] {
            list.removeAll { $0.id == ownerID }
            messages[threadID] = list
        }
        runs.removeAll { $0.id == runID }
        if drafts[threadID].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            drafts[threadID] = restoreDraft
        }
        refreshThreadSummary(threadID)
    }

    func stop(runID: String) {
        if fixtureMode {
            stopFixture(runID: runID)
            return
        }
        Task { [weak self] in
            await self?.stopLive(runID: runID)
        }
    }

    private func stopFixture(runID: String) {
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
        returnQueued(threadID: threadID)
    }

    private func stopLive(runID: String) async {
        if runID.hasPrefix("run_pending_") {
            if let index = runs.firstIndex(where: { $0.id == runID }) {
                runs[index].status = .stopping
                runs[index].updatedAt = Date()
            }
            return
        }
        guard let client else { return }
        lastError = nil
        do {
            let value = try await client.stopRun(runID: runID)
            if let updated = AndyWire.run(value) {
                upsertRun(updated)
                refreshThreadSummary(updated.threadID)
            } else if let index = runs.firstIndex(where: { $0.id == runID }) {
                runs[index].status = .stopping
                runs[index].updatedAt = Date()
                refreshThreadSummary(runs[index].threadID)
            }
        } catch {
            failLive(error)
        }
    }

    @discardableResult
    func respond(approvalID: String, choiceID: String) async -> Bool {
        if fixtureMode {
            return await respondFixture(approvalID: approvalID, choiceID: choiceID)
        }
        return await respondLive(approvalID: approvalID, choiceID: choiceID)
    }

    private func respondFixture(approvalID: String, choiceID: String) async -> Bool {
        guard let runIndex = runs.firstIndex(where: { $0.approval?.id == approvalID }),
              var approval = runs[runIndex].approval,
              approval.status == .pending,
              let choice = approval.choices.first(where: { $0.id == choiceID }) else { return false }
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
            return true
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

        let runID = runs[runIndex].id
        if simulateLatency {
            runTasks[runID] = Task { [weak self] in
                guard let self else { return }
                await self.completeApprovalRun(runID: runID, threadID: threadID, messageID: replyID)
            }
        } else {
            await completeApprovalRun(runID: runID, threadID: threadID, messageID: replyID)
        }
        return true
    }

    private func respondLive(approvalID: String, choiceID: String) async -> Bool {
        guard let client,
              let run = runs.first(where: { $0.approval?.id == approvalID }),
              let approval = run.approval,
              approval.status == .pending else { return false }
        lastError = nil
        do {
            let value = try await client.respondApproval(
                approvalID: approvalID,
                choice: choiceID,
                expectedRevision: String(approval.revision)
            )
            guard let updated = AndyWire.approval(value["approval"]),
                  let index = runs.firstIndex(where: { $0.id == updated.runID }) else { return false }
            runs[index].approval = updated
            runs[index].updatedAt = Date()
            if runs[index].status == .waiting { runs[index].status = .running }
            let threadID = runs[index].threadID
            refreshThreadSummary(threadID)
            if runTasks[updated.runID] == nil {
                followLiveRun(runID: updated.runID, threadID: threadID)
            }
            return true
        } catch let error as AndyAPIError where error.status == 409 {
            await refreshLiveRun(runID: run.id, threadID: run.threadID)
            lastError = error.message
            return false
        } catch {
            failLive(error)
            return false
        }
    }

    func askAndy(prompt: String) {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        panel = nil
        let busy = currentRun != nil || activeRun(in: selectedThreadID ?? "") != nil
        if busy { selectedThreadID = nil }
        draft = trimmed
        focusComposerToken += 1
    }

    func refreshAlerts() async {
        guard connected, !fixtureMode, connection?.alertsEnabled != false, let client else { return }
        do {
            let value = try await client.alerts(status: "active", limit: 50)
            let next = value["items"].array.compactMap(AndyWire.alert).filter { !clearing.contains($0.id) }
            if next != alerts { alerts = next }
        } catch let error as AndyAPIError where error.status == 404 {
            return
        } catch let error as AndyAPIError where error.status == 401 {
            failLive(error)
        } catch {
            return
        }
    }

    /// What Andy is watching, in every conversation. A follow-up that came and went in between is read as well.
    func refreshWatches() async {
        guard connected, !fixtureMode, capabilities.watches, let client,
              let value = try? await client.watches() else { return }
        let next = value["items"].array.compactMap(AndyWatch.init)
        guard connected, next != watches else { return }
        let settled = next.contains { watch in
            watch.threadID == selectedThreadID && watch.runID != nil && !watch.active
                && watches.contains { $0.id == watch.id && $0.active }
        }
        watches = next
        if settled, let threadID = selectedThreadID, activeRun(in: threadID) == nil { await loadMessages(threadID) }
    }

    func refreshRuns() async {
        guard connected, !fixtureMode, let client else { return }
        do {
            let runsValue = try await client.runs(status: "recent", limit: 50)
            let fetched = runsValue["items"].array.compactMap(AndyWire.run)
            var next = runs
            for run in fetched {
                if let existing = runs.first(where: { $0.id == run.id }),
                   existing.status.isActive,
                   runTasks[run.id] != nil,
                   run.status.isActive {
                    continue
                }
                if let index = next.firstIndex(where: { $0.id == run.id }) { next[index] = run } else { next.append(run) }
            }
            next.sort { $0.updatedAt > $1.updatedAt }
            // Nothing new means nothing to redraw.
            if next != runs { runs = next }
            for run in next where run.status.isActive && runTasks[run.id] == nil && !run.id.hasPrefix("run_pending_") {
                followLiveRun(runID: run.id, threadID: run.threadID)
            }
            for thread in threads {
                refreshThreadSummary(thread.id)
            }
            for threadID in queued.keys { releaseQueued(threadID: threadID) }
        } catch {
            lostTouch(error)
        }
    }

    // MARK: - Dashboard

    func loadWidgets() async {
        guard connected else { return }
        if fixtureMode {
            if !widgetsLoaded { widgets = Self.widgetFixtures }
            widgetsLoaded = true
            return
        }
        guard capabilities.dashboard, let client else { return }
        if !widgetsLoaded, let known = AndyCache.load("widgets") {
            widgets = known["items"].array.compactMap(AndyWidget.init)
        }
        do {
            let value = try await client.widgets()
            // A move that is not saved yet wins over the server's older order.
            guard orderTask == nil else { return }
            AndyCache.save("widgets", value)
            let next = value["items"].array.compactMap(AndyWidget.init)
            for widget in next where widgets.first(where: { $0.id == widget.id })?.updatedAt != widget.updatedAt { refreshingWidgets.remove(widget.id) }
            if next != widgets { widgets = next }
            widgetsLoaded = true
        } catch {
            lostTouch(error)
        }
    }

    func moveWidget(_ id: String, onto target: String) {
        let next = AndyWidget.moved(id, onto: target, in: widgets)
        guard next != widgets else { return }
        widgets = next
        guard !fixtureMode, let client else { return }
        orderTask?.cancel()
        orderTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled, let self else { return }
            do { try await client.orderWidgets(self.widgets.map(\.id)) } catch { if !Task.isCancelled { self.failLive(error) } }
            if !Task.isCancelled { self.orderTask = nil }
        }
    }

    func resizeWidget(_ id: String, _ size: AndyWidgetSize) {
        guard let index = widgets.firstIndex(where: { $0.id == id }) else { return }
        widgets[index].size = size
        changeWidget(id, method: "PATCH", body: ["size": .string(size.rawValue)])
    }

    func removeWidget(_ id: String) {
        widgets.removeAll { $0.id == id }
        changeWidget(id, method: "DELETE")
    }

    func refreshWidget(_ id: String) {
        refreshingWidgets.insert(id)
        changeWidget(id, method: "POST", action: "/refresh")
        Task { [weak self] in
            // The numbers land within a few seconds; look often until they do.
            for _ in 0..<10 {
                try? await Task.sleep(for: .seconds(3))
                guard let self, self.refreshingWidgets.contains(id) else { return }
                await self.loadWidgets()
            }
            self?.refreshingWidgets.remove(id)
        }
    }

    private func changeWidget(_ id: String, method: String, action: String = "", body: [String: JSONValue]? = nil) {
        guard !fixtureMode, let client else { return }
        Task { [weak self] in
            do {
                try await client.changeWidget(id, method: method, action: action, body: body)
            } catch {
                self?.failLive(error)
                await self?.loadWidgets()
            }
        }
    }

    /// Opens a new conversation with these words ready to send.
    func startChat(_ text: String) {
        goHome(compose: true)
        draft = text
    }

    func dismissAlert(id: String) async {
        if fixtureMode {
            alerts.removeAll { $0.id == id }
            return
        }
        guard let client else { return }
        do {
            clearing.insert(id)
            alerts.removeAll { $0.id == id }
            _ = try await client.dismissAlert(alertID: id)
        } catch {
            clearing.remove(id)
            await refreshAlerts()
            failLive(error)
        }
    }

    /// Clears what is on screen now. An alert that arrives meanwhile stays.
    func clearAlerts() async {
        let ids = activeAlerts.map(\.id)
        guard !ids.isEmpty else { return }
        alerts.removeAll { ids.contains($0.id) }
        guard !fixtureMode, let client else { return }
        clearing.formUnion(ids)
        do {
            _ = try await client.dismissAlerts(ids)
        } catch {
            clearing.subtract(ids)
            await refreshAlerts()
            failLive(error)
        }
    }

    private var clearing: Set<String> = []

    func loadDesktopSession(force: Bool = false) async {
        if fixtureMode {
            desktopError = nil
            desktopLoading = false
            return
        }
        if !force, let existing = desktopSession {
            if let expiresAt = existing.expiresAt {
                if expiresAt.timeIntervalSinceNow > 600 { return }
            } else {
                return
            }
        }
        guard let client else {
            desktopError = "Connect to Andy first to open the live desktop."
            return
        }
        desktopLoading = true
        desktopError = nil
        do {
            let value = try await client.desktopLink(ttlSeconds: 86400)
            guard let session = AndyWire.desktopSession(value) else {
                desktopError = "Andy returned an invalid desktop link."
                desktopLoading = false
                return
            }
            desktopSession = session
            desktopLoading = false
        } catch {
            desktopLoading = false
            if let api = error as? AndyAPIError, api.status == 401 {
                failLive(api)
            } else {
                desktopError = message(for: error)
            }
        }
    }

    private func completeFixtureRun(runID: String, threadID: String, messageID: String, prompt: String) async {
        if simulateLatency { try? await Task.sleep(for: .milliseconds(350)) }
        guard !Task.isCancelled, let runIndex = runs.firstIndex(where: { $0.id == runID }), runs[runIndex].status == .running else {
            runTasks[runID] = nil
            return
        }
        let now = Date()
        runs[runIndex].route = AndyRoute(level: threads.first { $0.id == threadID }?.effort ?? (prompt.count > 30 ? .max : .medium), model: prompt.count > 30 ? "gemini-4-hydrogen" : nil)
        if let first = runs[runIndex].progress.indices.first {
            runs[runIndex].progress[first].state = .done
            runs[runIndex].progress[first].at = now
        }
        serial += 1
        runs[runIndex].progress.append(AndyProgressStep(id: "step_\(serial)_lookup", label: "Checking the live state", state: .running, at: now))
        runs[runIndex].updatedAt = now

        if simulateLatency { try? await Task.sleep(for: .milliseconds(AndyMotion.frozen ? 450 : 5000)) }
        guard !Task.isCancelled, let currentIndex = runs.firstIndex(where: { $0.id == runID }), runs[currentIndex].status == .running else {
            runTasks[runID] = nil
            return
        }
        let finishedAt = Date()
        let reply = fixtureReply(for: prompt)
        if var list = messages[threadID], let index = list.firstIndex(where: { $0.id == messageID }) {
            list[index].text = reply
            if prompt.lowercased().contains("alt ring") || prompt.lowercased().contains("delete") { list[index].names = Self.fixtureNames }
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
            threads[threadIndex].preview = AndyText.plain(reply)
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

    /// Invented people for tests and previews.
    private static let fixtureNames: [AndyName] = [
        AndyName(kind: .player, key: "p1", name: "Morgan Testwell", url: URL(string: "https://example.com/character/p1"), country: "US", countryName: "United States", state: "NY", party: "Independent", discord: .init(id: "1", name: "morgan", image: nil)),
        AndyName(kind: .player, key: "p2", name: "Riley Sampleton", country: "US", countryName: "United States", state: "OH", party: "Example Party"),
        AndyName(kind: .player, key: "p3", name: "Jordan Placeholder", country: "JP", countryName: "Japan", banned: true, discord: .init(id: "3", name: "jordan", image: nil)),
        AndyName(kind: .company, key: "c1", name: "Example Tool Works", country: "US", ticker: "EXT", price: 268.8, head: "Morgan Testwell"),
        AndyName(kind: .country, key: "US", name: "United States", country: "US")
    ]

    private func fixtureReply(for prompt: String) -> String {
        let lower = prompt.lowercased()
        if lower.contains("attention") || lower.contains("brief") || lower.contains("today") {
            return "**Two things need you today.**\n\n- Review the pending release approval.\n- The overnight backup check passed; no action is needed.\n\nI will follow up when the worker deploy completes."
        }
        if lower.contains("alt ring") {
            return """
            **One pair needs a look: Morgan Testwell and Riley Sampleton share a device.** They are both in the United States and own shares in Example Tool Works.

            ```people
            [{"who":["Morgan Testwell","Riley Sampleton"],"detail":"Same device and browser. Six logins within 15 minutes.","value":"99.7%","tone":"bad"},{"who":["Jordan Placeholder"],"detail":"Matched to a banned account.","value":"98%","tone":"warn"}]
            ```

            ```next
            ["Pull their login history","Check the banned account"]
            ```
            """
        }
        if lower.contains("delete") {
            return """
            **Riley can delete the account now.** The button was failing because an old sale was still open, and that sale has closed.

            ```message
            {"to":"Riley Sampleton","reason":"Could not delete the account. It works now.","text":"Hi Riley, it's the studio. Deleting your account failed the other day because of a fault on our side. It's fixed, so you can go ahead whenever you like. Sorry for the trouble."}
            ```

            ```next
            ["Check nobody else is stuck","Watch for it for a week"]
            ```
            """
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

    // MARK: - Live service transport

    private func loadInitial(ready: Bool = true) async {
        guard ready else { return }
        async let overview: Void = refreshLiveOverview()
        async let waiting: Void = refreshAlerts()
        async let list: Void = loadCommands()
        async let models: Void = loadModels()
        async let watched: Void = refreshWatches()
        _ = await (overview, waiting, list, models, watched)
        if let selectedThreadID {
            await loadMessages(selectedThreadID)
        }
        for run in runs where run.status.isActive && runTasks[run.id] == nil {
            followLiveRun(runID: run.id, threadID: run.threadID)
        }
    }

    func loadCommands() async {
        guard connected, !fixtureMode, let client else { return }
        do {
            let value = try await client.commands()
            let parsed = value["items"].array.compactMap(AndyWire.command)
            if !parsed.isEmpty {
                commands = parsed
            }
        } catch {
            return
        }
    }

    /// Studio approvals are answered from Home; their chat is not a conversation.
    private func listed(_ value: JSONValue) -> [AndyThread] {
        value["items"].array.compactMap(AndyWire.thread).filter { $0.id != Self.studioApprovals }
    }

    private func refreshLiveOverview() async {
        guard let client else { return }
        do {
            async let threadsAnswer = client.threads(limit: 50)
            async let runsAnswer = client.runs(status: "recent", limit: 50)
            let (threadsValue, runsValue) = try await (threadsAnswer, runsAnswer)
            // Something typed while this loaded is not on the server's list yet.
            threads = threads.filter { $0.id.hasPrefix("thr_pending_") } + listed(threadsValue)
            runs = runs.filter { $0.id.hasPrefix("run_pending_") }
                + runsValue["items"].array.compactMap(AndyWire.run).sorted { $0.updatedAt > $1.updatedAt }
            AndyCache.save("threads", threadsValue)
            await refreshMain()
            if let current = selectedThreadID, !threads.contains(where: { $0.id == current }) {
                selectedThreadID = nil
            }
            for thread in threads {
                refreshThreadSummary(thread.id)
            }
        } catch {
            lostTouch(error)
        }
    }

    private func loadMessages(_ threadID: String) async {
        guard let client, !fixtureMode else { return }
        do {
            if messages[threadID] == nil, let known = AndyCache.load("m-" + threadID) {
                messages[threadID] = known["items"].array.compactMap(AndyWire.message).filter { $0.status != .streaming }
            }
            var collected: [AndyMessage] = []
            var cursor: String? = nil
            while collected.count < 300 {
                let page = try await client.messages(threadID: threadID, before: cursor, limit: collected.isEmpty ? 40 : 100)
                if cursor == nil { AndyCache.save("m-" + threadID, page) }
                let items = page["items"].array.compactMap(AndyWire.message)
                collected = items + collected
                // The newest page is enough to start reading.
                if cursor == nil, messages[threadID]?.isEmpty != false { messages[threadID] = collected }
                guard let next = nonempty(page["nextCursor"]), !items.isEmpty else { break }
                cursor = next
            }
            if let existing = messages[threadID] {
                // Words sent while this page was on its way are newer than anything on it.
                let newest = collected.last?.at ?? .distantPast
                for message in existing where message.status == .streaming || message.id.hasPrefix("msg_pending_") || message.at > newest {
                    if !collected.contains(where: { $0.id == message.id }) {
                        collected.append(message)
                    }
                }
            }
            if messages[threadID] != collected { messages[threadID] = collected }
        } catch {
            // With nothing on screen the owner needs to know why.
            if messages[threadID]?.isEmpty == false || Self.isConnection(error) { lostTouch(error) } else { failLive(error) }
        }
    }

    private func upsertRun(_ run: AndyRun) {
        if let index = runs.firstIndex(where: { $0.id == run.id }) {
            runs[index] = run
        } else {
            runs.insert(run, at: 0)
        }
        runs.sort { $0.updatedAt > $1.updatedAt }
    }

    private func isTerminal(runID: String) -> Bool {
        guard let run = runs.first(where: { $0.id == runID }) else { return true }
        return run.status == .done || run.status == .failed || run.status == .cancelled
    }

    private func clearStreamingMessage(runID: String, threadID: String) {
        streamingMessageIDs[runID] = nil
        pendingDeltas = pendingDeltas.filter { $0.value.runID != runID }
        guard var list = messages[threadID],
              let index = list.firstIndex(where: { $0.runID == runID && $0.status == .streaming }) else { return }
        list[index].text = ""
        messages[threadID] = list
    }

    private func ensureStreamingMessage(messageID: String, threadID: String, runID: String, at: Date = Date()) {
        var list = messages[threadID] ?? []
        if let index = list.firstIndex(where: { $0.id == messageID }) {
            list[index].runID = runID
            list[index].status = .streaming
        } else {
            list.append(AndyMessage(id: messageID, role: .andy, text: "", at: at, status: .streaming, runID: runID))
        }
        messages[threadID] = list
    }

    private func upsertMessage(_ message: AndyMessage, threadID: String) {
        var list = messages[threadID] ?? []
        if let index = list.firstIndex(where: { $0.id == message.id }) {
            list[index] = message
        } else {
            list.append(message)
        }
        messages[threadID] = list
    }

    private func followLiveRun(runID: String, threadID: String) {
        guard runTasks[runID] == nil, !away, let client else { return }
        let round = streamRound
        runTasks[runID] = Task { [weak self] in
            guard let self else { return }
            var attempt = 0
            while !Task.isCancelled {
                if attempt > 0 {
                    try? await Task.sleep(for: .seconds(min(Double(attempt), 8)))
                    if Task.isCancelled { break }
                    // After a couple of tries, ask whether it is still going.
                    if attempt > 2 {
                        self.lastEvents[runID] = nil
                        await self.refreshLiveRun(runID: runID, threadID: threadID)
                        if self.isTerminal(runID: runID) || attempt > 40 { break }
                    }
                }
                if self.lastEvents[runID] == nil { self.clearStreamingMessage(runID: runID, threadID: threadID) }
                do {
                    for try await event in client.runEvents(runID: runID, after: self.lastEvents[runID]) {
                        if Task.isCancelled { break }
                        attempt = 0
                        if !event.id.isEmpty { self.lastEvents[runID] = event.id }
                        self.applyLiveEvent(event, runID: runID, threadID: threadID)
                    }
                    if Task.isCancelled || self.isTerminal(runID: runID) { break }
                    attempt += 1
                } catch is CancellationError {
                    break
                } catch {
                    if Task.isCancelled || self.isTerminal(runID: runID) { break }
                    attempt += 1
                    self.lostTouch(error)
                }
            }
            guard self.streamRound == round else { return }
            self.runTasks[runID] = nil
            self.lastEvents[runID] = nil
        }
    }

    private func refreshLiveRun(runID: String, threadID: String) async {
        guard let client else { return }
        do {
            let value = try await client.getRun(runID: runID)
            if let run = AndyWire.run(value) {
                upsertRun(run)
                refreshThreadSummary(threadID)
            }
            await loadMessages(threadID)
            releaseQueued(threadID: threadID)
        } catch {
            lostTouch(error)
        }
    }

    /// Text arrives many times a second. Applying it in small batches keeps
    /// scrolling smooth while a long answer streams in.
    private func queueDelta(_ delta: String, messageID: String, threadID: String, runID: String, at: Date) {
        var pending = pendingDeltas[messageID] ?? AndyPendingDelta(threadID: threadID, runID: runID, text: "", at: at)
        pending.text += delta
        pending.at = at
        pendingDeltas[messageID] = pending
        guard flushTask == nil else { return }
        flushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(90))
            guard !Task.isCancelled, let self else { return }
            self.flushTask = nil
            self.flushDeltas()
        }
    }

    private func flushDeltas() {
        let batch = pendingDeltas
        pendingDeltas = [:]
        for (messageID, pending) in batch {
            var list = messages[pending.threadID] ?? []
            if let index = list.firstIndex(where: { $0.id == messageID }) {
                list[index].text += pending.text
                list[index].status = .streaming
                list[index].runID = pending.runID
                list[index].at = pending.at
            } else {
                list.append(AndyMessage(id: messageID, role: .andy, text: pending.text, at: pending.at, status: .streaming, runID: pending.runID))
            }
            messages[pending.threadID] = list
        }
    }

    private func applyLiveEvent(_ event: AndyServerEvent, runID: String, threadID: String) {
        let data = event.data
        let eventAt = AndyWire.date(data["at"]) ?? Date()
        switch event.name {
        case "run.started":
            if let index = runs.firstIndex(where: { $0.id == runID }) {
                if runs[index].status == .queued { runs[index].status = .running }
                if let route = AndyWire.route(data["route"]) { runs[index].route = route }
                runs[index].updatedAt = eventAt
            }
            refreshThreadSummary(threadID)
        case "message.started":
            guard let messageID = nonempty(data["messageId"]) else { break }
            streamingMessageIDs[runID] = messageID
            ensureStreamingMessage(messageID: messageID, threadID: threadID, runID: runID, at: eventAt)
        case "message.delta":
            guard let delta = nonempty(data["delta"]) else { break }
            guard let messageID = nonempty(data["messageId"]) ?? streamingMessageIDs[runID] else { break }
            streamingMessageIDs[runID] = messageID
            queueDelta(delta, messageID: messageID, threadID: threadID, runID: runID, at: eventAt)
        case "message.completed":
            guard let messageID = nonempty(data["messageId"]) ?? streamingMessageIDs[runID] else { break }
            pendingDeltas[messageID] = nil
            let text = data["text"].string
            let status = AndyWire.messageStatus(data["status"].string)
            if var list = messages[threadID], let index = list.firstIndex(where: { $0.id == messageID }) {
                list[index].text = text
                list[index].names = AndyWire.names(data)
                list[index].status = status
                list[index].at = eventAt
                list[index].runID = runID
                messages[threadID] = list
            } else {
                messages[threadID, default: []].append(
                    AndyMessage(id: messageID, role: .andy, text: text, at: eventAt, status: status, runID: runID, names: AndyWire.names(data))
                )
            }
            streamingMessageIDs[runID] = nil
        case "run.progress":
            guard let step = AndyWire.step(data["step"]),
                  let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            runs[index].progress.removeAll { $0.id.hasPrefix("step_opt_") }
            if let stepIndex = runs[index].progress.firstIndex(where: { $0.id == step.id }) {
                runs[index].progress[stepIndex] = step
            } else {
                runs[index].progress.append(step)
                runs[index].progress = Array(runs[index].progress.suffix(80))
            }
            runs[index].updatedAt = eventAt
        case "run.update":
            // He has gone back to work, so what he just wrote moves up between his steps.
            guard let step = AndyWire.step(data["step"]), let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            if let messageID = nonempty(data["messageId"]) ?? streamingMessageIDs[runID] {
                pendingDeltas[messageID] = nil
                messages[threadID]?.removeAll { $0.id == messageID }
                streamingMessageIDs[runID] = nil
            }
            if !runs[index].progress.contains(where: { $0.id == step.id }) {
                runs[index].progress.removeAll { $0.id.hasPrefix("step_opt_") }
                runs[index].progress.append(step)
            }
        case "run.note":
            guard let note = nonempty(data["note"]), let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            runs[index].note = note
        case "approval.requested":
            guard let approval = AndyWire.approval(data["approval"]),
                  let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            runs[index].approval = approval
            runs[index].status = .waiting
            runs[index].updatedAt = eventAt
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
        case "approval.resolved":
            guard let approvalID = nonempty(data["approvalId"]),
                  let index = runs.firstIndex(where: { $0.id == runID }),
                  var approval = runs[index].approval,
                  approval.id == approvalID else { break }
            let status = AndyApprovalStatus(rawValue: data["status"].string) ?? .withdrawn
            if approval.status == .pending && status != .pending {
                approval.revision += 1
            }
            approval.status = status
            runs[index].approval = approval
            if runs[index].status == .waiting && (status == .approved || status == .rejected) {
                runs[index].status = .running
            }
            runs[index].updatedAt = eventAt
            refreshThreadSummary(threadID)
        case "run.completed":
            guard let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            runs[index].status = .done
            runs[index].endedAt = eventAt
            runs[index].updatedAt = eventAt
            runs[index].errorMessage = nil
            if let messageID = nonempty(data["messageId"]) { runs[index].resultMessageID = messageID }
            if runs[index].approval?.status == .pending { runs[index].approval?.status = .withdrawn }
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
            releaseQueued(threadID: threadID)
            catchUp(after: threadID)
            if capabilities.dashboard { Task { [weak self] in await self?.loadWidgets() } }
        case "run.failed":
            guard let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            runs[index].status = .failed
            runs[index].endedAt = eventAt
            runs[index].updatedAt = eventAt
            runs[index].errorMessage = nonempty(data["error"]["message"]) ?? "Andy could not finish this run."
            if runs[index].approval?.status == .pending { runs[index].approval?.status = .withdrawn }
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
            releaseQueued(threadID: threadID)
        case "run.cancelled":
            guard let index = runs.firstIndex(where: { $0.id == runID }) else { break }
            runs[index].status = .cancelled
            runs[index].endedAt = eventAt
            runs[index].updatedAt = eventAt
            if runs[index].approval?.status == .pending { runs[index].approval?.status = .withdrawn }
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
            returnQueued(threadID: threadID)
        case "goal.updated":
            if let goal = AndyWire.goal(data["goal"]),
               let idx = threads.firstIndex(where: { $0.id == goal.threadID }) {
                threads[idx].goal = goal
            }
        default:
            break
        }
    }

    private func touchThread(_ threadID: String, at date: Date) {
        if let index = threads.firstIndex(where: { $0.id == threadID }) {
            threads[index].updatedAt = date
        }
    }

    private func refreshThreadSummary(_ threadID: String) {
        guard let threadIndex = threads.firstIndex(where: { $0.id == threadID }) else { return }
        var thread = threads[threadIndex]
        thread.pendingApprovalCount = runs.filter {
            $0.threadID == threadID && $0.approval?.status == .pending
        }.count
        thread.activeRunID = activeRun(in: threadID)?.id
        if let latest = messages[threadID]?.last(where: { $0.role == .andy && !$0.text.isEmpty }) {
            thread.preview = AndyText.plain(latest.text)
        }
        if thread != threads[threadIndex] { threads[threadIndex] = thread }
    }

    private static let offerFixture = """
    **This is a bigger job**, so I would give it its own thread and keep this chat free.

    ```thread
    {"title":"Bank lending","goal":"Find out why banks stopped lending this week, fix the cause and check it on the next two turns.","effort":"high"}
    ```
    """

    private static let briefFixture = """
    Turns are quicker than last week, and one release needs you.

    ```stats
    [{"label":"Turn time","value":"39 s","change":"-6 s","good":true},{"label":"Players today","value":"412","change":"+8%","good":true}]
    ```

    ```chart
    {"type":"line","title":"Turn time this week","unit":"s","x":["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],"series":[{"name":"Turn time","values":[47,45,46,44,41,40,39]}],"target":45,"note":"Under the 45 second goal since Thursday."}
    ```

    The overnight backup check passed.

    ```ask
    {"question":"Which one first?","options":["Review the release","Go through tickets"],"multi":false}
    ```
    """

    private func loadFixtures() {
        let now = Date()
        let calendar = Calendar.current
        func ago(minutes: Int) -> Date { calendar.date(byAdding: .minute, value: -minutes, to: now) ?? now }

        connected = true
        fixtureMode = true
        offline = ProcessInfo.processInfo.arguments.contains("--offline")
        connection = AndyConnection(
            serverName: "Andy",
            host: "andy.example",
            deviceName: "iPhone",
            apiVersion: 1,
            isPreview: true,
            capabilities: .everything
        )
        let withMain = ProcessInfo.processInfo.arguments.contains("--main-chat")
        connection?.capabilities.mainChat = withMain

        let releaseThread = AndyThread(
            id: "thr_release",
            title: "Release readiness",
            preview: "The website change is live. The worker deploy is still pending.",
            updatedAt: ago(minutes: 2),
            pendingApprovalCount: 1,
            activeRunID: "run_waiting",
            parentThreadID: nil,
            childThreadCount: 1
        )
        let workerSubThread = AndyThread(
            id: "thr_worker_sub",
            title: "Worker queue check",
            preview: "Checking worker backlog and retry timing separately.",
            updatedAt: ago(minutes: 4),
            pendingApprovalCount: 0,
            activeRunID: nil,
            parentThreadID: "thr_release",
            childThreadCount: 0
        )
        let briefThread = AndyThread(
            id: "thr_brief",
            title: "Morning brief",
            preview: "Turns are quicker than last week, and one release needs you.",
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
            activeRunID: "run_running",
            goal: AndyGoal(
                threadID: "thr_turn",
                objective: "Find why the last turn paused and verify worker health",
                status: .active,
                turnsUsed: 1,
                maxTurns: 10,
                subgoals: [
                    AndySubgoal(id: "sg_1", text: "Inspect last turn record", done: true),
                    AndySubgoal(id: "sg_2", text: "Confirm worker log & retry state", done: false)
                ],
                lastSummary: "",
                updatedAt: ago(minutes: 1)
            )
        )
        let deployThread = AndyThread(
            id: "thr_deploy",
            title: "Worker deploy check",
            preview: "The deploy check timed out before it could confirm the build.",
            updatedAt: ago(minutes: 56),
            pendingApprovalCount: 0,
            activeRunID: nil
        )
        threads = [turnThread, releaseThread, workerSubThread, briefThread, deployThread]
        if withMain {
            var main = AndyThread(id: "thr_main", title: "Main chat", preview: "Bank lending deserves its own thread.", updatedAt: ago(minutes: 3))
            main.main = true
            threads.insert(main, at: 0)
        }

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
            "thr_main": [
                AndyMessage(id: "msg_main_1", role: .owner, text: "Banks have stopped lending. Can you sort it?", at: ago(minutes: 4), status: .final),
                AndyMessage(id: "msg_main_2", role: .andy, text: Self.offerFixture, at: ago(minutes: 3), status: .final)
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
                    text: Self.briefFixture,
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
                    AndyProgressStep(id: "step_turn_0", label: "Reading how the last turn ended", state: .done, at: ago(minutes: 1)),
                    AndyProgressStep(id: "step_turn_say", label: "The turn did finish, but it stopped for four minutes while working out party money. I'm checking what it was waiting for.", state: .done, at: ago(minutes: 1), said: []),
                    AndyProgressStep(id: "step_turn_1", label: "Comparing it with the turns before", state: .done, at: ago(minutes: 1)),
                    AndyProgressStep(id: "step_turn_2", label: "Checking the worker log", state: .running, at: ago(minutes: 0))
                ],
                approval: nil,
                route: AndyRoute(level: .high, model: "gemini-4-hydrogen"),
                note: "Checking what stopped the last turn before it finished…"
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
        if ProcessInfo.processInfo.arguments.contains("--watching") {
            watches = AndyWatch.samples(now: now)
            if withMain { threads.append(AndyWatch.sampleThread(now: now)) }
        }
        // A studio approval, whose chat is never in the list.
        if ProcessInfo.processInfo.arguments.contains("--studio-approval") {
            runs.insert(AndyRun(
                id: "ext_release",
                threadID: Self.studioApprovals,
                threadTitle: "Studio approvals",
                status: .waiting,
                title: "Approve production release PR #4321",
                startedAt: ago(minutes: 3),
                updatedAt: ago(minutes: 3),
                endedAt: nil,
                resultMessageID: nil,
                errorMessage: nil,
                progress: [AndyProgressStep(id: "step_ext_1", label: "Waiting for your decision", state: .running, at: ago(minutes: 3))],
                approval: AndyApproval(
                    id: "apr_ext_release",
                    runID: "ext_release",
                    threadID: Self.studioApprovals,
                    revision: 1,
                    title: "Approve production release PR #4321",
                    summary: "Promote development -> main for PR #4321 at revision 7906bd03.",
                    targetLabel: "lakesidegamedev/example#4321",
                    choices: approval.choices,
                    status: .pending,
                    createdAt: ago(minutes: 3),
                    expiresAt: nil
                )
            ), at: 0)
        }

        alerts = [
            AndyAlert(
                id: "al_sentry_fixture",
                kind: "sentry",
                severity: .critical,
                title: "New Sentry group: Checkout timeout",
                summary: "Fatal group AHD-123 has 7 events in the last hour. Most affected players never reach the payment step.",
                targetLabel: "AHD-123",
                targetURL: URL(string: "https://lakeside-games.sentry.io/issues/123/"),
                actionLabel: "Open in Sentry",
                actionURL: URL(string: "https://lakeside-games.sentry.io/issues/123/"),
                prompt: "Investigate Sentry group AHD-123 (Checkout timeout) and report the cause.",
                source: "sentry",
                createdAt: ago(minutes: 12),
                updatedAt: ago(minutes: 12),
                dismissedAt: nil
            ),
            AndyAlert(
                id: "al_promote_fixture",
                kind: "promote",
                severity: .warning,
                title: "Stuck promote: development -> main",
                summary: "PR #1234 has waited 22m after required checks passed with a migration change. A developer needs to approve the release batch.",
                targetLabel: "PR #1234",
                targetURL: URL(string: "https://github.com/lakesidegamedev/AHDGame/pull/1234"),
                actionLabel: "Open PR",
                actionURL: URL(string: "https://github.com/lakesidegamedev/AHDGame/pull/1234"),
                prompt: "Diagnose stuck promote PR #1234 at a1b2c3d4 and report what still blocks the release.",
                source: "staff_proactive",
                createdAt: ago(minutes: 22),
                updatedAt: ago(minutes: 5),
                dismissedAt: nil
            )
        ]

    }
}

private struct AndyPendingDelta {
    let threadID: String
    let runID: String
    var text: String
    var at: Date
}

/// Unsent text per conversation. The home screen has its own.
@MainActor
final class AndyDrafts: ObservableObject {
    @Published private var values: [String: String] = [:]

    subscript(threadID: String?) -> String {
        get { values[threadID ?? "home"] ?? "" }
        set {
            let key = threadID ?? "home"
            if (values[key] ?? "") != newValue { values[key] = newValue.isEmpty ? nil : newValue }
        }
    }

    func clear() { values = [:] }
}
