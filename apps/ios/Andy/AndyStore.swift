import Combine
import Foundation
import UIKit
import LakesideCore

@MainActor
final class AndyStore: ObservableObject {
    @AndyChanged var connected = false
    @AndyChanged var connection: AndyConnection? = nil
    @AndyChanged var threads: [AndyThread] = []
    /// Announced like the rest, except for new words in a reply that is already
    /// on screen: those reach only its own row, through `liveText`.
    var messages: [String: [AndyMessage]] {
        get { heldMessages }
        set {
            guard newValue != heldMessages else { return }
            objectWillChange.send()
            heldMessages = newValue
            syncLiveText()
        }
    }
    private var heldMessages: [String: [AndyMessage]] = [:]
    private var liveTexts: [String: AndyLiveText] = [:]
    /// Says that words arrived, for the listeners that are not a row.
    let streamed = PassthroughSubject<Void, Never>()
    /// Announced like the rest, except for the steps of a run that is going: with several agents at work those come many
    /// times a second, and each one would draw every screen again. They are shown together, a few times a second at most.
    var runs: [AndyRun] {
        get { heldRuns }
        set {
            guard newValue != heldRuns else { return }
            say()
            heldRuns = newValue
            lookAtHidden()
            lookAtNeeds()
        }
    }
    private var heldRuns: [AndyRun] = []
    private var stepsPace = AndyStepsPace()
    private var stepsTask: Task<Void, Never>?
    private var stepsDue = Date.distantFuture

    /// Whatever is announced takes the steps that were waiting along.
    private func say() {
        stepsTask?.cancel()
        stepsTask = nil
        stepsPace.said(at: Date())
        objectWillChange.send()
    }

    /// One change to one run. Only a new state or approval is announced at once.
    private func change(_ runID: String, _ body: (inout AndyRun) -> Void) {
        guard let index = heldRuns.firstIndex(where: { $0.id == runID }) else { return }
        var run = heldRuns[index]
        body(&run)
        let old = heldRuns[index]
        guard run != old else { return }
        if run.status != old.status || run.approval != old.approval || run.route != old.route {
            var next = heldRuns
            next[index] = run
            runs = next
            return
        }
        heldRuns[index] = run
        let wait = stepsPace.wait(open: run.threadID == selectedThreadID, now: Date()), due = Date().addingTimeInterval(wait)
        guard wait > 0 else { return say() }
        if stepsTask != nil, stepsDue <= due { return }
        stepsTask?.cancel()
        stepsDue = due
        stepsTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            self?.say()
        }
    }
    /// What waits for the owner, steadied so the number does not flicker.
    @AndyChanged private(set) var needs: [AndyApproval] = []
    private var steady = AndySteadyNeeds()
    private var dropTask: Task<Void, Never>?
    @AndyChanged var alerts: [AndyAlert] = []
    @AndyChanged var watches: [AndyWatch] = [] {
        didSet { lookAtHidden() }
    }
    @AndyChanged private(set) var desk = AndyDesk()
    /// Questions just answered from the main chat, until his own list knows.
    private var answered: Set<String> = []
    private var answeredCards: Set<String> = []
    /// Cards the owner put away.
    @AndyChanged private(set) var hidden = AndyHiddenCards() {
        didSet { if hidden != oldValue, !fixtureMode { hidden.save() } }
    }
    /// The open conversation. Nothing open means the home screen.
    @AndyChanged var selectedThreadID: String? = nil
    @AndyChanged var panel: AndyPanel? = nil
    @AndyChanged var openUsageOnSettings = false
    /// The run whose approval the review sheet shows.
    @AndyChanged private(set) var reviewRunID: String? = nil
    @AndyChanged var connectError: String? = nil
    @AndyChanged var pairing = false
    @AndyChanged var restoring = false
    @AndyChanged var lastError: String? = nil
    @AndyChanged var focusComposerToken = 0
    /// One message per conversation, sent when the current run finishes.
    @AndyChanged var queued: [String: String] = [:]
    /// Conversations where the owner asked to see the desktop inline.
    @AndyChanged var desktopThreads: Set<String> = []
    @AndyChanged var options = AndyThreadOptions()
    @AndyChanged var modelProviders: [AndyModelProvider] = []
    @AndyChanged private(set) var modelUse = AndyModelUse.load()
    /// Drafts live apart from the store so typing never redraws the screen.
    let drafts: AndyDrafts
    @AndyChanged var desktopSession: AndyDesktopSession? = nil
    @AndyChanged var desktopLoading = false
    @AndyChanged var desktopError: String? = nil
    @AndyChanged var commands: [AndySlashCommand] = AndySlashCommand.builtIn
    @AndyChanged var statusToast: String? = nil
    /// Requests a day and how many are used, for people who have a number.
    @AndyChanged private(set) var allowance: AndyAllowance? = nil
    @AndyChanged private var planSeen = UserDefaults.standard.string(forKey: "andy-plan-seen") ?? ""
    /// Andy has not answered for several seconds. Short drops never set this.
    @AndyChanged private(set) var offline = false
    /// He just came back after a drop the owner saw.
    @AndyChanged private(set) var returned = false
    @AndyChanged private(set) var effortLevels: [AndyEffortLevel] = []
    @AndyChanged var threadsTab = AndyThreadsTab.chats
    @AndyChanged private(set) var board: AndyBoard?
    @AndyChanged private(set) var boardMissing = false
    /// The next message from Home starts a side chat instead of joining the main one.
    @AndyChanged private(set) var fresh = false
    @AndyChanged private var marks = AndyReadMarks()
    // These three stay @Published: the panel listens to each one, and the
    // synthesised `objectWillChange` needs at least one to stay the same object.
    @Published private(set) var widgets: [AndyWidget] = []
    @Published private(set) var widgetsLoaded = false
    @Published private(set) var refreshingWidgets: Set<String> = []

    /// Messages not yet with Andy. They are on disk before they are sent.
    @AndyChanged private(set) var outbox = AndyOutbox() {
        didSet { if outbox != oldValue, !fixtureMode { outboxFile?.saveAsync(outbox) } }
    }
    @AndyChanged private(set) var pins = AndyPins()
    /// Changes to the pins still on their way to the server.
    private var pinning = 0
    /// The conversation whose new name is being typed.
    @AndyChanged var renaming: AndyThread? = nil
    /// The message a search asked for, and the one lit up on arrival.
    @AndyChanged private(set) var focus: AndyFocus? = nil
    @AndyChanged private(set) var lit: String? = nil
    /// The server has said what is running, so what this phone knows is not from an earlier day.
    @AndyChanged private(set) var heardRuns = false
    let places = AndyPlaces()
    /// Sent from here and accepted, but no model has been chosen for it yet.
    private var choosing: Set<String> = []

    private let outboxFile: AndyOutboxFile?
    private var outboxTask: Task<Void, Never>?
    /// Being sent at this moment.
    private var sending: Set<String> = []
    /// Opened from a search although the list does not reach that far back.
    private var opened: Set<String> = []
    private var copyTask: Task<Void, Never>?
    private var restoreBegan = false

    private var probe: Task<Void, Never>?
    private var catchUpTask: Task<Void, Never>?
    /// The last event seen of each answer, so a dropped stream carries on there.
    private var lastEvents: [String: String] = [:]
    private var streamRound = 0
    private var away = false
    var isAway: Bool { away }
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
    private var polling = false
    /// When everything was last asked for.
    private var askedAt = Date.distantPast
    private var polls = 0
    private var follows = AndyFollowPace()

    var capabilities: AndyCapabilities { connection?.capabilities ?? AndyCapabilities() }
    /// Studio health and plan usage are the owner's. Other people's apps never hear about them.
    var showsStudio: Bool { capabilities.models || connection?.isPreview == true }

    /// Someone the owner let in: they have the Workboard and nothing else.
    var boardOnly: Bool { capabilities.board && !capabilities.chat }

    var draft: String {
        get { drafts[selectedThreadID] }
        set { drafts[selectedThreadID] = newValue }
    }

    init(fixtures: Bool = false) {
        drafts = AndyDrafts(defaults: fixtures ? nil : .standard)
        outboxFile = fixtures ? nil : .standard
        if fixtures {
            loadFixtures()
            return
        }
        hidden = AndyHiddenCards.load()
        if let saved = AndyCredentialStore.load(), let url = try? ServerOrigin.url(saved.server) {
            savedSession = saved
            client = AndyAPIClient(baseURL: url, token: saved.token)
            restoring = true
            openCopy(host: url.host ?? "andy")
        }
    }

    #if DEBUG
    /// A signed-in store for tests, with its own file for waiting messages.
    init(client: AndyAPIClient, outboxFile: AndyOutboxFile) {
        drafts = AndyDrafts(defaults: nil)
        self.outboxFile = outboxFile
        self.client = client
        outbox = outboxFile.load()
        connected = true
        connection = AndyConnection(serverName: "Andy", host: "andy.example", deviceName: "iPhone", apiVersion: 1, isPreview: false)
        placeWaiting()
    }
    #endif

    /// Shows what this phone last knew, before anything is asked of the server.
    private func openCopy(host: String) {
        pins = .load()
        outbox = outboxFile?.load() ?? AndyOutbox()
        guard let me = AndyCache.load("me"), let known = AndyCache.load("threads") else { return }
        applyMe(me, fallbackHost: host)
        threads = listed(known)
        let ids = Set(threads.map(\.id))
        threads += (AndyCache.load("kept").map(listed) ?? []).filter { !ids.contains($0.id) }
        placeWaiting()
        loadingOverview = true
        connected = true
        restoring = false
    }

    /// A conversation that was started without a connection exists only here until its first message goes out.
    private func placeWaiting() {
        for item in outbox.items {
            guard let chat = item.newChat, !threads.contains(where: { $0.id == item.threadID }) else { continue }
            var thread = AndyThread(id: item.threadID, title: chat.title, preview: String(item.text.prefix(120)), updatedAt: item.at)
            thread.model = chat.model
            thread.effort = chat.effort.flatMap { AndyEffort(rawValue: $0) }
            thread.fullAccess = chat.fullAccess
            threads.insert(thread, at: 0)
        }
    }

    static func isLocal(_ threadID: String) -> Bool { threadID.hasPrefix("thr_pending_") }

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
        allowance = value["dailyLimit"].number.map { AndyAllowance(limit: Int($0), used: Int(value["usedToday"].number ?? 0)) }
    }

    private func clearSessionState() {
        outboxTask?.cancel()
        outboxTask = nil
        copyTask?.cancel()
        copyTask = nil
        for task in runTasks.values { task.cancel() }
        runTasks = [:]
        streamingMessageIDs = [:]
        savedSession = nil
        client = nil
        // After the client is gone, so an answer still on its way cannot be written down again.
        AndyCache.clear()
        AndyFaces.shared.clear()
        catchUpTask?.cancel()
        catchUpTask = nil
        outbox = AndyOutbox()
        outboxFile?.clearAsync()
        pins = AndyPins()
        pins.save()
        places.clear()
        opened = []
        heardRuns = false
        AndyCredentialStore.clear()
        connected = false
        connection = nil
        board = nil
        boardMissing = false
        threads = []
        messages = [:]
        readBefore = []
        runs = []
        forgetNeeds()
        allowance = nil
        alerts = []
        watches = []
        desk = AndyDesk()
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
                // Soon at first, then less and less often while Andy stays out of reach.
                try? await Task.sleep(for: .seconds(attempt == 1 ? 1.5 : attempt < 6 ? 4 : attempt < 12 ? 10 : 30))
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

    /// Worth trying again later with the same message: the server was not reached, or could not take it yet.
    static func canWait(_ error: Error) -> Bool {
        if error is CancellationError || isConnection(error) { return true }
        guard let api = error as? AndyAPIError else { return false }
        return api.code == "thread_busy" || [408, 429, 502, 503, 504].contains(api.status)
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
            self.flushOutbox()
        }
    }

    @MainActor func retryConnectionNow() {
        guard !fixtureMode, let client = self.client else { return }
        probe?.cancel()
        probe = nil
        offlineHidden = false
        probe = Task { [weak self] in
            do {
                _ = try await client.me(timeout: 6)
                guard !Task.isCancelled, let self else { return }
                self.probe = nil
                self.backInTouch()
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.probe = nil
                self.lostTouch(error)
            }
        }
    }

    /// Leaving the app ends its connections. Closing them first means coming
    /// back is a fresh start instead of a row of errors.
    func stepAway() {
        guard connected, !fixtureMode, !away else { return }
        away = true
        probe?.cancel()
        probe = nil
        catchUpTask?.cancel()
        catchUpTask = nil
        stopStreams()
    }

    func comeBack() {
        guard away else { return }
        away = false
        // What was running then may be over by now.
        heardRuns = false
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
            self.flushOutbox()
        }
    }

    /// Looks once at a job while the app is on its way out, when nothing is streaming any more.
    func peek(runID: String) async -> Bool {
        guard away, !fixtureMode, let client, let run = (try? await client.getRun(runID: runID)).flatMap(AndyWire.run) else { return false }
        guard away, client === self.client else { return false }
        upsertRun(run)
        refreshThreadSummary(run.threadID)
        if !run.status.isActive, let page = try? await client.messages(threadID: run.threadID, limit: 40) {
            keep("m-" + run.threadID, page, from: client)
            for message in page["items"].array.compactMap(AndyWire.message) where message.runID == runID && messages[run.threadID] != nil {
                upsertMessage(message, threadID: run.threadID)
            }
        }
        return true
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

    /// Updates `needs`, and comes back when a missing one is due to leave.
    func lookAtNeeds(now: Date = Date()) {
        let approvals = runs.compactMap(\.approval)
        steady.look(
            pending: approvals.filter { $0.status == .pending },
            answered: Set(approvals.filter { $0.status != .pending }.map(\.id)),
            now: now
        )
        needs = steady.items
        dropTask?.cancel()
        dropTask = nil
        guard let due = steady.nextDrop else { return }
        dropTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0.1, due.timeIntervalSinceNow + 0.1)))
            guard !Task.isCancelled else { return }
            self?.lookAtNeeds()
        }
    }

    /// Signing out empties the list at once.
    private func forgetNeeds() {
        dropTask?.cancel()
        dropTask = nil
        steady = AndySteadyNeeds()
        needs = []
    }

    var activeAlerts: [AndyAlert] {
        alerts.filter { $0.dismissedAt == nil && !AndyPlanNote.isQuota($0) }
    }

    /// What to say about a limit, and what marks it as said. A plan is mentioned once until it starts over.
    private var limitNote: AndyPlanNote? {
        if let allowance, let text = AndyPlanNote.left(limit: allowance.limit, used: allowance.used) {
            return AndyPlanNote(id: "today-\(allowance.used)", text: text)
        }
        return AndyPlanNote.from(alerts.filter { $0.dismissedAt == nil })
    }

    var planLine: String? { limitNote.flatMap { $0.id == planSeen ? nil : $0.text } }

    /// The same words for the model picker, which keeps showing them.
    var planState: String? { limitNote?.text }

    func sawPlanLine() {
        guard let note = limitNote, note.id != planSeen else { return }
        planSeen = note.id
        UserDefaults.standard.set(note.id, forKey: "andy-plan-seen")
    }

    var alertCount: Int { activeAlerts.count }

    var needsYouCount: Int { needs.count }

    var runningCount: Int {
        runs.filter { $0.status == .running || $0.status == .queued || $0.status == .stopping }.count
    }

    func restore() async {
        guard !restoreBegan, !fixtureMode, let activeClient = client else {
            if client == nil { restoring = false }
            return
        }
        restoreBegan = true
        let host = activeClient.baseURL.host ?? "andy"
        defer { loadingOverview = false }
        // The copy on this phone is already on screen.
        let started = connected
        do {
            async let overview: Void = loadInitial(ready: started)
            let me = try await activeClient.me()
            keep("me", me, from: activeClient)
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

    /// Writes an answer down for next time, unless the owner signed out while it was on its way.
    private func keep(_ name: String, _ value: JSONValue, from source: AndyAPIClient) {
        guard source === client else { return }
        AndyCache.save(name, value)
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
            keep("me", me, from: newClient)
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

    // MARK: - Push

    func registerPhone(token: String) async -> Bool {
        guard capabilities.push, let client else { return false }
        return (try? await client.registerPhone(token: token)) != nil
    }

    func forgetPhone() async {
        guard capabilities.push, let client else { return }
        try? await client.forgetPhone()
    }

    func keepCard(runID: String, token: String, kind: String) async -> Bool {
        guard capabilities.push, let client else { return false }
        return (try? await client.keepCard(runID: runID, token: token, kind: kind)) != nil
    }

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
        board = nil
        threads = []
        messages = [:]
        readBefore = []
        runs = []
        forgetNeeds()
        allowance = nil
        alerts = []
        watches = []
        desk = AndyDesk()
        outbox = AndyOutbox()
        places.clear()
        heardRuns = false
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

    /// A finished job that was put away opens like any other.
    private func fetchThread(_ id: String, reaching messageID: String?) {
        guard let client, !fixtureMode, !Self.isLocal(id) else { return }
        Task { [weak self] in
            guard let value = try? await client.thread(id), let self, let thread = AndyWire.thread(value) else {
                self?.showToast("That chat could not be opened")
                return
            }
            self.opened.insert(thread.id)
            self.upsertThread(thread)
            self.openThread(id, reaching: messageID)
        }
    }

    func openThread(_ id: String, reaching messageID: String? = nil, fromRail: Bool = false) {
        guard threads.contains(where: { $0.id == id }) else { return fetchThread(id, reaching: messageID) }
        openedFromRail = fromRail
        if let id = selectedThreadID { marks.read(id) }
        marks.read(id)
        fresh = false
        showCopy(of: id)
        selectedThreadID = id
        panel = nil
        guard !fixtureMode else { return }
        Task { [weak self] in
            guard let self else { return }
            await self.loadMessages(id, reaching: messageID)
            if let run = self.activeRun(in: id), self.runTasks[run.id] == nil {
                self.followLiveRun(runID: run.id, threadID: id)
            }
        }
    }

    /// Puts the copy on this phone in place before the conversation is drawn, so it opens at its end and stays there.
    private func showCopy(of threadID: String) {
        guard !fixtureMode, messages[threadID] == nil else { return }
        let known = AndyCache.load("m-" + threadID)?["items"].array.compactMap(AndyWire.message).filter { $0.status != .streaming } ?? []
        let shown = outbox.shown(in: threadID, over: known)
        if !shown.isEmpty { messages[threadID] = shown }
    }

    // MARK: - Search

    var canSearch: Bool { capabilities.search && !fixtureMode }

    func search(_ text: String, cursor: String? = nil) async throws -> AndySearchPage {
        guard let client else { throw AndyAPIError(status: 0, code: "network", message: "Connect to Andy first.", retryable: true) }
        do {
            return AndySearchPage(try await client.search(text, cursor: cursor))
        } catch {
            if (error as? AndyAPIError)?.status == 401 { failLive(error) }
            throw error
        }
    }

    /// Opens the conversation at the message that was found.
    func openMessage(_ hit: AndySearchHit) async {
        if !threads.contains(where: { $0.id == hit.threadID }) {
            guard let client else { return }
            do {
                guard let thread = AndyWire.thread(try await client.thread(hit.threadID)) else { return }
                opened.insert(thread.id)
                upsertThread(thread)
            } catch {
                return failLive(error)
            }
        }
        openMessage(hit.messageID, in: hit.threadID)
    }

    func openMessage(_ messageID: String?, in threadID: String) {
        if let messageID {
            places.set(threadID, AndyPlace(message: messageID, anchor: 0.25, found: true))
            focus = AndyFocus(threadID: threadID, messageID: messageID, turn: (focus?.turn ?? 0) + 1)
        }
        openThread(threadID, reaching: messageID)
    }

    /// Lights a message for a moment so the eye finds it.
    func light(_ messageID: String) {
        lit = messageID
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.8))
            if self?.lit == messageID { self?.lit = nil }
        }
    }

    // MARK: - Pins and names

    func togglePin(_ threadID: String) {
        guard pins.toggle(threadID) else { return showToast("You can pin up to \(AndyPins.limit) chats") }
        AndyHaptics.light()
        sharePins()
    }

    func movePin(_ threadID: String, by step: Int) {
        pins.move(threadID, by: step)
        AndyHaptics.light()
        sharePins()
    }

    /// Saves the pins here and with the server. A list that was asked for before this must not undo it.
    private func sharePins() {
        guard !fixtureMode else { return }
        pins.save()
        guard capabilities.threadOrder, let client else { return }
        let ids = pins.ids.filter { !Self.isLocal($0) }
        pinning += 1
        Task { [weak self] in
            do { try await client.orderThreads(ids) } catch { self?.failLive(error) }
            self?.pinning -= 1
        }
    }

    /// Takes the order the server has. Pins from before it kept them go up once.
    private func takePins(_ fetched: [AndyThread]) {
        guard capabilities.threadOrder, pinning == 0 else { return }
        let placed = AndyPins.placed(fetched)
        if AndyPins.handOver(), placed.ids.isEmpty, !pins.ids.isEmpty { return sharePins() }
        guard placed != pins else { return }
        pins = placed
        pins.save()
    }

    func renameThread(_ threadID: String, title: String) async {
        let clean = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        guard !clean.isEmpty, let index = threads.firstIndex(where: { $0.id == threadID }), threads[index].title != clean else { return }
        let before = threads[index].title
        threads[index].title = clean
        guard !fixtureMode, !Self.isLocal(threadID), let client else { return }
        do {
            if let updated = AndyWire.thread(try await client.patchThread(threadID: threadID, title: clean)) { upsertThread(updated) }
        } catch {
            if let index = threads.firstIndex(where: { $0.id == threadID }) { threads[index].title = before }
            failLive(error)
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
        catchUpTask?.cancel()
        catchUpTask = Task { [weak self] in
            for wait in [1.5, 5] {
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled, let self, self.client != nil else { return }
                // Andy may also have put chats away, so what is gone goes here too.
                async let o: Void = self.refreshLiveOverview()
                async let w: Void = self.refreshWatches()
                async let d: Void = self.refreshDesk()
                async let r: Void = self.refreshRuns()
                _ = await (o, w, d, r)
                if let main = self.mainThread, self.selectedThreadID == main.id, threadID != main.id, self.activeRun(in: main.id) == nil {
                    await self.loadMessages(main.id)
                }
            }
            if !Task.isCancelled { self?.catchUpTask = nil }
        }
    }

    var rootThreads: [AndyThread] {
        let ids = Set(threads.filter { !$0.archived }.map(\.id))
        return threads
            .filter { !$0.archived && ($0.parentThreadID == nil || !ids.contains($0.parentThreadID ?? "")) }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    /// Chats worth one tap or one swipe from the header.
    func railThreads(current: String) -> [AndyThread] {
        let active = Set(threads.compactMap { activeRun(in: $0.id) == nil ? nil : $0.id })
        railOrder = AndyRailOrder.ids(threads, current: current, active: active, held: railOrder, pinned: pins.ids)
        return railOrder.compactMap { id in threads.first { $0.id == id } }
    }

    func refreshAll() async {
        guard !fixtureMode else { return }
        await refreshLiveOverview()
        await refreshAlerts()
        await refreshDesk()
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
        if !capabilities.commands, let words = plainWords(trimmed) {
            await send(words)
            return
        }
        if capabilities.commands, trimmed.hasPrefix("/") && attachments.isEmpty && !voice {
            await runCommand(trimmed)
            return
        }
        countModelUse()
        sawPlanLine()
        allowance?.used += 1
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

    /// What the Try again and Carry on buttons say where there are no commands.
    private func plainWords(_ command: String) -> String? {
        if command == "/continue" { return "Carry on where you stopped." }
        guard command == "/retry", let id = selectedThreadID else { return nil }
        let last = messages[id]?.last { $0.role == .owner }?.text ?? ""
        return last.isEmpty || last == "/retry" ? "Please try that again." : last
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
        let key = UUID().uuidString
        do {
            _ = try await client.steerRun(runID: run.id, text: trimmed, key: key)
            showToast("Andy has it")
            return true
        } catch {
            if error is CancellationError || Self.isConnection(error) {
                // It may have arrived all the same, so it waits under the same key.
                hold(AndyOutgoing(id: key, threadID: threadID, text: trimmed, at: Date(), steers: run.id))
                lostTouch(error)
                return true
            }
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
        flushOutbox()
        guard !outbox.holds(threadID), queued[threadID] != nil, activeRun(in: threadID) == nil else { return }
        Task { [weak self] in
            // The server closes the finished run a moment after telling us.
            try? await Task.sleep(for: .milliseconds(400))
            guard let self, self.activeRun(in: threadID) == nil, !self.outbox.holds(threadID), let text = self.queued.removeValue(forKey: threadID) else { return }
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
        guard !fixtureMode, !Self.isLocal(threadID), let client else { return }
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
        guard !settings.isEmpty, !fixtureMode, !Self.isLocal(threadID), let client else { return }
        do {
            let value = try await client.patchThread(threadID: threadID, extra: settings)
            if let updated = AndyWire.thread(value) { upsertThread(updated) }
            // An answer is sized when its message is sent, so say which one a change is for.
            let choice = settings["effort"].map { AndyEffort(rawValue: $0.string)?.name ?? "Auto" } ?? "The new model"
            switch value["applies"].string {
            case "now": showToast("Starting again with your change")
            case "next": showToast("\(choice) starts with your next message")
            default: break
            }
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
            let helium = ["gemini-helium", "claude-sonnet-5-6"], opus = ["claude-opus-5-6", "gemini-4-neon"], normal = ["deepseek-v4.1-flash:1214"]
            effortLevels = [(AndyEffort.low, normal), (.medium, normal), (.mediumHigh, helium), (.high, helium), (.max, opus)].map { AndyEffortLevel(level: $0.0, model: $0.1[0], models: $0.1) }
            return
        }
        guard let client, let value = try? await client.models() else { return }
        effortLevels = value["levels"].array.compactMap { row in
            AndyEffort(rawValue: row["id"].string).map { AndyEffortLevel(level: $0, model: nonempty(row["model"]) ?? value["current"]["model"].string, models: row["models"].array.compactMap { nonempty($0) }) }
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
        guard !Self.isLocal(parentID) else { return showToast("This works once the first message is sent") }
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
            pins.remove(threadID)
            showToast("Archived conversation")
            return
        }
        if Self.isLocal(threadID) { return dropLocal(threadID) }
        guard let client else { return }
        do {
            _ = try await client.patchThread(threadID: threadID, archived: true)
            drafts[threadID] = ""
            outbox.removeAll(in: threadID)
            pins.remove(threadID)
            pins.save()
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

    /// Older servers have no nudge, and a chat on this phone has no one to nudge.
    func canNudge(_ thread: AndyThread) -> Bool {
        !Self.isLocal(thread.id) && commands.contains { $0.name == "nudge" }
    }

    /// Picks stalled work up again, or asks Andy where he stands while he works. In the main chat it covers every thread.
    func nudge(_ threadID: String) async {
        guard let client else { return }
        do {
            let value = try await client.executeCommand(threadID: threadID, input: "/nudge")
            showToast(nonempty(value["summary"]) ?? "Andy is on it")
            if let thread = AndyWire.thread(value["thread"]) { upsertThread(thread) }
            if let message = AndyWire.message(value["message"]) { upsertMessage(message, threadID: threadID) }
            if let run = AndyWire.run(value["run"]) {
                upsertRun(run)
                refreshThreadSummary(run.threadID)
                if run.status.isActive && runTasks[run.id] == nil { followLiveRun(runID: run.id, threadID: run.threadID) }
            }
        } catch {
            failLive(error)
        }
    }

    private func runLiveCommand(_ raw: String) async {
        guard let activeClient = client else { return }
        if let selectedThreadID, Self.isLocal(selectedThreadID) {
            if drafts[selectedThreadID].isEmpty { drafts[selectedThreadID] = raw }
            return showToast("Commands work here once the first message is sent")
        }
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
            if Self.isConnection(error), drafts[threadID].isEmpty { drafts[threadID] = raw }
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
        run.route == nil && (run.status == .queued || run.status == .running)
            && (fixtureMode || run.id.hasPrefix("run_pending_") || choosing.contains(run.id))
    }

    /// Not published: it is worked out while the row is drawn.
    private var railOrder: [String] = []
    var railWidths: [String: CGFloat] = [:]
    /// A chat picked from the row fades in, so the row does not zoom with it.
    private(set) var openedFromRail = false

    func viewID(_ threadID: String) -> String { viewIDs[threadID] ?? threadID }

    /// Puts a new conversation on screen the moment it is sent. It has only this
    /// phone's name until the server gives it a real one.
    private func showPlaceholder(_ item: AndyOutgoing, title: String) {
        var thread = AndyThread(id: item.threadID, title: title, preview: String(item.text.prefix(120)), updatedAt: item.at)
        thread.model = options.model
        thread.effort = options.effort
        thread.fullAccess = options.fullAccess
        threads.insert(thread, at: 0)
        messages[item.threadID] = []
        options = AndyThreadOptions()
        fresh = false
        selectedThreadID = item.threadID
        panel = nil
    }

    /// The conversation has its real name. Everything shown under the first one moves along.
    private func finishPlaceholder(_ placeholder: String, threadID: String) {
        let watching = selectedThreadID == placeholder
        viewIDs[threadID] = placeholder
        if !drafts[placeholder].isEmpty { drafts[threadID] = drafts[placeholder] }
        if let words = queued.removeValue(forKey: placeholder) { queued[threadID] = words }
        let written = messages[placeholder] ?? []
        messages[threadID] = (messages[threadID] ?? []) + written
        for index in runs.indices where runs[index].threadID == placeholder { runs[index].threadID = threadID }
        places.move(from: placeholder, to: threadID)
        if watching { selectedThreadID = threadID }
        drafts[placeholder] = ""
        messages[placeholder] = nil
        threads.removeAll { $0.id == placeholder }
    }

    /// Takes away a conversation that never reached the server.
    private func dropLocal(_ threadID: String) {
        if selectedThreadID == threadID { selectedThreadID = nil }
        outbox.removeAll(in: threadID)
        drafts[threadID] = ""
        queued[threadID] = nil
        messages[threadID] = nil
        runs.removeAll { $0.threadID == threadID }
        threads.removeAll { $0.id == threadID }
    }

    private func sendLive(_ trimmed: String, to target: String? = nil, attachments: [String] = [], voice: Bool = false) async {
        guard client != nil else { return }
        var threadID = target ?? selectedThreadID
        var item = AndyOutgoing(id: UUID().uuidString, threadID: "", text: trimmed, attachments: attachments, at: Date())
        if target == nil, threadID == nil || currentThread == nil {
            let title = trimmed.isEmpty ? "Photo" : String(trimmed.prefix(60))
            if voice {
                // Voice follows the conversation by name, so it waits for the real one.
                threadID = await createLiveThread(title: title, select: true)
                if threadID == nil {
                    if drafts[nil].isEmpty { drafts[nil] = trimmed }
                    return
                }
            } else {
                item.newChat = AndyOutgoing.NewChat(
                    key: UUID().uuidString, title: title, model: options.model, effort: options.effort?.rawValue,
                    fullAccess: options.fullAccess && capabilities.fullAccess
                )
                item.threadID = "thr_pending_" + item.id
                showPlaceholder(item, title: title)
            }
        }
        if item.newChat == nil {
            guard let threadID else { return }
            guard activeRun(in: threadID) == nil else {
                queueNext(trimmed, threadID: threadID)
                return
            }
            item.threadID = threadID
        }
        item.context = takeSeen()
        lastError = nil
        if !voice, item.newChat == nil, outbox.holds(item.threadID) {
            // Earlier words are still waiting, and these come after them.
            hold(item)
            flushOutbox()
            return
        }
        if !voice { outbox.add(item) }
        showSending(item)
        await deliver(item, waits: !voice)
    }

    /// The message and the start of the work appear at once, before the server has answered.
    private func showSending(_ item: AndyOutgoing) {
        let threadID = item.threadID
        messages[threadID, default: []].append(item.message(waiting: false))
        upsertRun(AndyRun(
            id: item.runID,
            threadID: threadID,
            threadTitle: threads.first(where: { $0.id == threadID })?.title ?? "New conversation",
            status: .queued,
            title: item.text.isEmpty ? "Look at a photo" : String(item.text.prefix(80)),
            startedAt: item.at,
            updatedAt: item.at,
            progress: [AndyProgressStep(id: "step_opt_" + item.id, label: "Thinking", state: .running, at: item.at)]
        ))
        nameFromFirstWords(item)
    }

    private func nameFromFirstWords(_ item: AndyOutgoing) {
        if let index = threads.firstIndex(where: { $0.id == item.threadID }) {
            if threads[index].title == "New conversation" || threads[index].title.isEmpty {
                threads[index].title = item.text.isEmpty ? "Photo" : String(item.text.prefix(60))
            }
            threads[index].preview = String(item.text.prefix(120))
            threads[index].updatedAt = Date()
        }
        refreshThreadSummary(item.threadID)
    }

    // MARK: - What he is looking at

    /// The last card or panel opened. It goes with the next message, if that comes soon.
    private var seen: (context: [String: String], at: Date)?

    func saw(_ screen: String, item: String? = nil, at: Date = Date()) {
        var context = ["screen": screen]
        context["item"] = item
        seen = (context, at)
    }

    /// Used once, and dropped after three minutes.
    func takeSeen(now: Date = Date()) -> [String: String]? {
        defer { seen = nil }
        guard let seen, now.timeIntervalSince(seen.at) < 180 else { return nil }
        return seen.context
    }

    // MARK: - Waiting messages

    private enum Delivery { case sent, waiting, unreachable, refused }

    /// Sends one message, now or again. Every try carries the same key, so a
    /// message whose answer was lost on the way back is not sent twice.
    @discardableResult
    private func deliver(_ first: AndyOutgoing, waits: Bool = true) async -> Delivery {
        guard let activeClient = client else { return .unreachable }
        var item = first
        sending.insert(item.id)
        defer { sending.remove(item.id) }
        do {
            if let runID = item.steers {
                do {
                    _ = try await activeClient.steerRun(runID: runID, text: item.text, key: item.id)
                    outbox.remove(item.id)
                    messages[item.threadID]?.removeAll { $0.id == item.messageID }
                    showToast("Andy has it")
                    return .sent
                } catch let error as AndyAPIError where error.code != "network" && error.status != 401 {
                    item.steers = nil
                    outbox.stopSteering(item.id)
                }
            }
            if let chat = item.newChat {
                item.threadID = try await openChat(chat, placeholder: item.threadID, with: activeClient)
                item.newChat = nil
            }
            let response = try await activeClient.sendMessage(
                threadID: item.threadID, text: item.text, attachments: item.attachments, voice: !waits, context: item.context, key: item.id)
            guard activeClient === client else { return .refused }
            guard let owner = AndyWire.message(response["message"]), let run = AndyWire.run(response["run"]) else {
                giveBack(item)
                lastError = "Andy returned an unexpected response."
                return .refused
            }
            await arrived(item, owner: owner, run: run)
            return .sent
        } catch {
            guard activeClient === client else { return .refused }
            return undelivered(item, error, waits: waits)
        }
    }

    /// Makes the conversation a waiting message starts. Repeating it with the same key finds the one already made.
    private func openChat(_ chat: AndyOutgoing.NewChat, placeholder: String, with source: AndyAPIClient) async throws -> String {
        let value = try await source.createThread(title: chat.title, fullAccess: chat.fullAccess, key: chat.key)
        guard var thread = AndyWire.thread(value) else {
            throw AndyAPIError(status: 502, code: "invalid_response", message: "Andy returned an unexpected conversation.", retryable: false)
        }
        // What was picked or typed while it was waiting counts too.
        let local = threads.first { $0.id == placeholder }
        var settings: [String: JSONValue] = [:]
        if let model = local.map(\.model) ?? chat.model { settings["model"] = .string(model) }
        if let effort = local.map({ $0.effort?.rawValue }) ?? chat.effort { settings["effort"] = .string(effort) }
        if let local, local.fullAccess != chat.fullAccess { settings["fullAccess"] = .bool(local.fullAccess) }
        if let local, local.title != chat.title { settings["title"] = .string(local.title) }
        if !settings.isEmpty {
            thread = AndyWire.thread(try await source.patchThread(threadID: thread.id, extra: settings)) ?? thread
        }
        guard source === client else { throw CancellationError() }
        upsertThread(thread)
        outbox.move(from: placeholder, to: thread.id)
        finishPlaceholder(placeholder, threadID: thread.id)
        return thread.id
    }

    private func arrived(_ item: AndyOutgoing, owner: AndyMessage, run answered: AndyRun) async {
        let threadID = item.threadID
        outbox.remove(item.id)
        // A conversation that is not loaded is left for its next opening.
        if var list = messages[threadID] {
            let known = list.contains { $0.id == owner.id }
            if let index = list.firstIndex(where: { $0.id == item.messageID }) {
                if known { list.remove(at: index) } else { list[index] = owner }
            } else if !known {
                list.append(owner)
            }
            messages[threadID] = list
        }
        let wasStopping = runs.first(where: { $0.id == item.runID })?.status == .stopping
        runs.removeAll { $0.id == item.runID }
        nameFromFirstWords(item)
        // The answer to a repeated message is the one from the first time, so the work can be over by now.
        if let known = runs.first(where: { $0.id == answered.id }), !known.status.isActive { return }
        var run = answered
        if run.progress.isEmpty && run.status.isActive {
            run.progress = [AndyProgressStep(id: "step_opt_" + item.id, label: "Thinking", state: .running, at: item.at)]
        }
        // The choice is still being made until the stream says what it was.
        if run.route == nil, run.status.isActive { choosing.insert(run.id) }
        upsertRun(run)
        refreshThreadSummary(threadID)
        followLiveRun(runID: run.id, threadID: threadID)
        if wasStopping { await stopLive(runID: run.id) }
    }

    private func undelivered(_ item: AndyOutgoing, _ error: Error, waits: Bool) -> Delivery {
        let stopping = runs.first(where: { $0.id == item.runID })?.status == .stopping
        runs.removeAll { $0.id == item.runID }
        if waits, !stopping, Self.canWait(error) {
            mark(item, waiting: true)
            refreshThreadSummary(item.threadID)
            guard error is CancellationError || Self.isConnection(error) else { return .waiting }
            lostTouch(error)
            return .unreachable
        }
        giveBack(item)
        if !stopping || !Self.canWait(error) { failLive(error) }
        return .refused
    }

    private func mark(_ item: AndyOutgoing, waiting: Bool) {
        guard var list = messages[item.threadID] else { return }
        if let index = list.firstIndex(where: { $0.id == item.messageID }) {
            list[index].waiting = waiting
        } else {
            list.append(item.message(waiting: waiting))
        }
        messages[item.threadID] = list
    }

    /// Keeps a message in line without trying it first.
    private func hold(_ item: AndyOutgoing) {
        outbox.add(item)
        mark(item, waiting: true)
        nameFromFirstWords(item)
    }

    /// Takes a message out of the line and puts its words back in the message box.
    private func giveBack(_ item: AndyOutgoing) {
        outbox.remove(item.id)
        messages[item.threadID]?.removeAll { $0.id == item.messageID }
        runs.removeAll { $0.id == item.runID }
        var box: String? = item.threadID
        if Self.isLocal(item.threadID), !outbox.holds(item.threadID) {
            if let thread = threads.first(where: { $0.id == item.threadID }) {
                options = AndyThreadOptions(model: thread.model, effort: thread.effort, fullAccess: thread.fullAccess)
            }
            let typed = drafts[item.threadID]
            dropLocal(item.threadID)
            box = nil
            if !typed.isEmpty, drafts[nil].isEmpty { drafts[nil] = typed }
        } else if !threads.contains(where: { $0.id == item.threadID }) {
            box = nil
        }
        if !item.text.isEmpty { drafts[box] = drafts[box].isEmpty ? item.text : item.text + "\n" + drafts[box] }
        refreshThreadSummary(item.threadID)
    }

    /// The owner changed their mind about a message that is still waiting.
    func takeBack(_ messageID: String) {
        guard let item = outbox.item(messageID: messageID) else { return }
        guard !sending.contains(item.id) else { return showToast("It is being sent right now") }
        if item.newChat != nil, outbox.items.contains(where: { $0.threadID == item.threadID && $0.id != item.id }) {
            return showToast("Take back the later messages first")
        }
        giveBack(item)
        focusComposerToken += 1
    }

    func sendWaiting() { flushOutbox() }

    /// Sends what is waiting, oldest first, one at a time. Safe to call at any moment.
    private func flushOutbox() {
        guard !fixtureMode, connected, !away, outboxTask == nil, client != nil, !outbox.isEmpty else { return }
        outboxTask = Task { [weak self] in
            var tried: Set<String> = []
            while !Task.isCancelled {
                guard let self, !self.away,
                      let item = self.outbox.next(skipping: tried.union(self.sending), busy: { self.activeRun(in: $0) != nil }) else { break }
                tried.insert(item.id)
                if await self.deliver(item) == .unreachable { break }
            }
            if !Task.isCancelled { self?.outboxTask = nil }
        }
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
        guard let client else { return false }
        guard let run = runs.first(where: { $0.approval?.id == approvalID }), let approval = run.approval, approval.status == .pending else {
            return await respondOnBoard(approvalID: approvalID, choiceID: choiceID, client: client)
        }
        defer { Task { await loadBoard() } }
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

    /// Something from anywhere in the studio is asked in the main chat, not in the middle of whatever happens to be open.
    /// More to say about something that was decided. It goes to the job that came of it, or to the main chat.
    func addNote(to item: AndyBoard.Decision) {
        let words = "About my answer to \"\(item.approval.smart.headline)\": "
        guard let job = item.job else { return askAndy(inMain: true, prompt: words) }
        panel = nil
        if drafts[job].isEmpty { drafts[job] = words }
        openThread(job)
        focusComposerToken += 1
    }

    func askAndy(inMain: Bool = false, prompt: String) {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        panel = nil
        if inMain, let main = mainThread {
            if selectedThreadID != main.id { openThread(main.id) }
            draft = prompt
            focusComposerToken += 1
            return
        }
        let busy = currentRun != nil || activeRun(in: selectedThreadID ?? "") != nil
        if busy { selectedThreadID = nil }
        draft = trimmed
        focusComposerToken += 1
    }

    /// One look for news that no open stream would bring. Nil when there was no
    /// need to look, otherwise whether anything changed.
    func pollOnce() async -> Bool? {
        // Never two at once, and not right after something else asked.
        guard !polling, !loadingOverview, Date().timeIntervalSince(askedAt) > 8 else { return nil }
        polling = true
        defer { polling = false }
        askedAt = Date()
        if boardOnly { return nil }
        if capabilities.board, polls % 3 == 0 || board == nil { await loadBoard() }
        let alertsBefore = alerts, watchesBefore = watches, runsBefore = runs, deskBefore = desk
        async let a: Void = refreshAlerts()
        async let w: Void = refreshWatches()
        async let d: Void = refreshDesk()
        // An open stream already says how its job is going; other jobs are looked for less often then.
        if runTasks.isEmpty || polls % 3 == 0 {
            async let r: Void = refreshRuns()
            _ = await (a, w, d, r)
        } else {
            _ = await (a, w, d)
        }
        polls += 1
        return alerts != alertsBefore || watches != watchesBefore || runs != runsBefore || desk != deskBefore
    }

    // MARK: - Cards

    /// The decision a watch is waiting for, if it still is.
    func approval(for watch: AndyWatch) -> AndyApproval? {
        guard let id = watch.approvalRunID, let approval = runs.first(where: { $0.id == id })?.approval,
              approval.status == .pending else { return nil }
        return approval
    }

    func urgency(of watch: AndyWatch) -> AndyUrgency {
        approval(for: watch) != nil ? .decision : watch.state == .trouble ? .failed : .calm
    }

    private func urgency(of run: AndyRun) -> AndyUrgency {
        run.status == .waiting ? .decision : run.status == .failed ? .failed : .calm
    }

    private static func stepsCard(_ runID: String) -> String { "steps:" + runID }

    private static func reportCard(_ messageID: String) -> String { "report:" + messageID }

    /// Work from a finished thread that has not landed yet, or got stuck on the way.
    func unfinished(in threadID: String) -> AndyWatch? {
        watches.filter { $0.threadID == threadID && $0.state != .done && $0.state != .replaced }.max { $0.startedAt < $1.startedAt }
    }

    /// Puts one line away. It changes nothing about the thread or the work behind it.
    func putAway(_ report: AndyThreadReport, message: String) {
        hidden.hide(Self.reportCard(message), report.worked ? .calm : .failed)
    }

    /// A line put away stays away unless the work behind it runs into trouble.
    func isAway(_ message: AndyMessage) -> Bool {
        guard !hidden.isEmpty, message.text.hasPrefix("```report"), hidden.ids.contains(Self.reportCard(message.id)) else { return false }
        return AndyThreadReport.alone(in: message.text).flatMap { unfinished(in: $0.thread) }?.state != .trouble
    }

    func hides(_ watch: AndyWatch) -> Bool { hidden.hides(watch.id, urgency(of: watch)) }

    func hidesSteps(of run: AndyRun) -> Bool { hidden.hides(Self.stepsCard(run.id), urgency(of: run)) }

    func hide(_ watch: AndyWatch) { hidden.hide(watch.id, urgency(of: watch)) }

    func hideSteps(of run: AndyRun) { hidden.hide(Self.stepsCard(run.id), urgency(of: run)) }

    /// A card that newly fails or needs a decision comes back.
    private func lookAtHidden() {
        guard !hidden.isEmpty else { return }
        var next = hidden
        for id in hidden.ids {
            if let watch = watches.first(where: { $0.id == id }) {
                next.saw(id, urgency(of: watch))
            } else if let run = runs.first(where: { Self.stepsCard($0.id) == id }) {
                next.saw(id, urgency(of: run))
            }
        }
        hidden = next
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

    // MARK: - His desk

    /// The desk with the decisions this phone already knows about, so one is never missing for a few seconds.
    var deskNow: AndyDesk {
        var now = desk
        let waiting = Set(needs.map(\.id))
        now.needs.removeAll { $0.approval && !waiting.contains($0.id) }
        let listed = Set(now.needs.map(\.id))
        now.ready.removeAll { $0.approval && !waiting.contains($0.id) }
        let found = needs.filter { !listed.contains($0.id) && !now.ready.map(\.id).contains($0.id) }.map { approval in
            AndyDesk.Need(id: approval.id, threadID: approval.threadID, title: threads.first { $0.id == approval.threadID }?.title ?? approval.smart.kindLabel, text: approval.smart.headline, approval: true, at: approval.createdAt)
        }
        // With Ultra on nothing asks, so these lie ready like the rest.
        if now.ultra == true { now.ready = now.needs + found + now.ready; now.needs = [] } else { now.needs.insert(contentsOf: found, at: 0) }
        return now
    }

    func refreshDesk() async {
        guard connected, !fixtureMode, capabilities.desk, let client, let value = try? await client.desk() else { return }
        var next = AndyDesk(value)
        next.needs.removeAll { answered.contains($0.id) }
        next.ready.removeAll { answered.contains($0.id) }
        if connected, next != desk { desk = next }
    }

    /// Answers a question from another thread without leaving this one.
    func answer(_ need: AndyDesk.Need, with words: String) async {
        answered.insert(need.id)
        desk.needs.removeAll { $0.id == need.id }
        desk.ready.removeAll { $0.id == need.id }
        guard !fixtureMode else { return }
        await sendLive(words, to: need.threadID)
        // By now his own list knows. If the answer did not arrive, the question comes back.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            self?.answered.remove(need.id)
            await self?.refreshDesk()
        }
    }

    /// Answers a side thread's question from its card in the main chat. The same as answering it there or from the list.
    func answer(message: AndyMessage, askedIn thread: String, with words: String) async {
        // Answered once already, and the card has not gone yet.
        guard !answeredCards.contains(message.id) else { return }
        answeredCards.insert(message.id)
        showToast("Sent to that thread")
        if let need = (desk.needs + desk.ready).first(where: { !$0.approval && $0.threadID == thread }) {
            await answer(need, with: words)
        } else if !fixtureMode {
            await sendLive(words, to: thread)
        }
        Task { [weak self] in
            // If it did not arrive, the card still stands and can be used again.
            try? await Task.sleep(for: .seconds(20))
            self?.answeredCards.remove(message.id)
        }
    }

    /// A yes or no to a step that waits, given from the list.
    func settle(_ approval: AndyApproval, _ choice: AndyApprovalChoice) async {
        if await respond(approvalID: approval.id, choiceID: choice.id) {
            AndyHaptics.success()
            await refreshDesk()
        } else { showToast(lastError ?? "Could not save that. Try again.") }
    }

    /// Opens the place where something was asked, ready for a question about it.
    func askAbout(_ need: AndyDesk.Need) {
        let there = need.threadID != Self.studioApprovals && threads.contains { $0.id == need.threadID }
        guard let id = there ? need.threadID : mainThread?.id else { return }
        if need.approval, drafts[id].isEmpty { drafts[id] = "About \"\(need.text)\": " }
        if selectedThreadID != id { openThread(id) }
        focusComposerToken += 1
    }

    /// Takes a question off the list without an answer. It stays in its own conversation.
    func close(_ need: AndyDesk.Need) async {
        desk.needs.removeAll { $0.id == need.id }
        desk.ready.removeAll { $0.id == need.id }
        guard !fixtureMode, let client else { return }
        do { try await client.changeDesk(["close": .string(need.threadID), "asked": .string(need.asked)]) } catch { showToast("That did not reach Andy") }
        await refreshDesk()
    }

    /// Yes to the questions that were on screen. One that came up since stays.
    func yesToAll(_ list: [AndyDesk.Need]) async {
        let ids = Set(list.map(\.id))
        answered.formUnion(ids)
        desk.needs.removeAll { ids.contains($0.id) }
        desk.ready.removeAll { ids.contains($0.id) }
        guard !fixtureMode, let client else { return }
        do {
            try await client.changeDesk(["yes": .array(list.map { .object(["id": .string($0.id), "asked": .string($0.asked)]) })])
            AndyHaptics.success()
        } catch { showToast("That did not reach Andy") }
        answered.subtract(ids)
        await refreshDesk()
    }

    /// Archives finished jobs. They can be brought back.
    func archiveJobs(_ ids: [String]) async {
        desk.finished.removeAll { ids.contains($0.threadID) }
        for index in threads.indices where ids.contains(threads[index].id) { threads[index].archived = true }
        guard !fixtureMode, let client else { return }
        do { try await client.changeDesk(["archive": .array(ids.map { .string($0) })]) } catch {
            showToast("That did not reach Andy")
            for index in threads.indices where ids.contains(threads[index].id) { threads[index].archived = false }
        }
        await refreshDesk()
    }

    /// Lets him work through the night, or stops it.
    func setNight(_ on: Bool) async {
        desk.night = on
        guard !fixtureMode, let client else { return }
        do { try await client.changeDesk(["night": .bool(on)]) } catch { showToast("That did not reach Andy") }
        await refreshDesk()
    }

    /// Lets him go ahead with everything the owner asked for, or has him ask again.
    func setUltra(_ on: Bool) async {
        desk.ultra = on
        guard !fixtureMode, let client else { return }
        do { try await client.changeDesk(["ultra": .bool(on)]) } catch { showToast("That did not reach Andy") }
        await refreshDesk()
    }

    /// A suggestion that is not wanted now. He does not make it again.
    func notNow(_ card: String) async {
        desk.later.insert(card)
        guard !fixtureMode, let client else { return }
        do { try await client.tellDesk(later: card) } catch {
            desk.later.remove(card)
            showToast("That did not reach Andy")
        }
    }

    /// What finished was read once the list had been open.
    func sawDesk() {
        guard !desk.finished.isEmpty else { return }
        desk.finished = []
        guard !fixtureMode, let client else { return }
        Task { try? await client.tellDesk() }
    }

    func message(_ id: String) -> AndyMessage? { selectedThreadID.flatMap { messages[$0]?.last { $0.id == id } } }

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
            runs = next
            for run in next where run.status.isActive && runTasks[run.id] == nil && !run.id.hasPrefix("run_pending_") && follows.allows(run.id) {
                followLiveRun(runID: run.id, threadID: run.threadID)
            }
            refreshThreadSummaries()
            for threadID in queued.keys { releaseQueued(threadID: threadID) }
            flushOutbox()
        } catch {
            lostTouch(error)
        }
    }

    // MARK: - Workboard

    /// Older decisions are on the Workboard after their job has left the recent list.
    private func respondOnBoard(approvalID: String, choiceID: String, client: AndyAPIClient) async -> Bool {
        guard let item = board?.decisions.first(where: { $0.id == approvalID }), item.open else {
            lastError = "This was already decided."
            await loadBoard()
            return false
        }
        lastError = nil
        do {
            _ = try await client.respondApproval(approvalID: approvalID, choice: choiceID, expectedRevision: String(item.approval.revision))
            await loadBoard()
            return true
        } catch {
            await loadBoard()
            lastError = message(for: error)
            return false
        }
    }

    func loadBoard() async {
        guard connected, capabilities.board else { return }
        if fixtureMode {
            var sample = (try? JSONValue.parse(Self.boardFixture)).flatMap { AndyBoard($0) }
            for index in sample?.decisions.indices ?? 0..<0 {
                let id = sample?.decisions[index].id
                if let now = runs.first(where: { $0.approval?.id == id })?.approval { sample?.decisions[index].approval = now }
            }
            board = sample
            return
        }
        guard let client else { return }
        do {
            let value = try await client.board()
            guard client === self.client, let next = AndyBoard(value) else { return }
            board = next
            boardMissing = false
        } catch let error as AndyAPIError where error.status == 404 {
            boardMissing = true
        } catch let error as AndyAPIError where error.status == 401 && boardOnly {
            clearSessionState()
            connectError = error.message
        } catch {
            return
        }
    }

    func sharedThread(_ id: String) async -> AndySharedThread? {
        if fixtureMode { return (try? JSONValue.parse(Self.sharedFixture)).flatMap { AndySharedThread($0) } }
        guard let client, let value = try? await client.board("threads/" + id) else { return nil }
        return AndySharedThread(value)
    }

    func share(_ decision: String, with people: [String]) async throws {
        guard let client else { return }
        _ = try await client.board("decisions/" + decision + "/people", method: "PUT", body: ["people": .array(people.map { .string($0) })])
        await loadBoard()
    }

    /// Gives the new thread's id.
    func startShared(title: String, words: String, people: [String], about: String?, key: String) async throws -> String {
        guard let client else { return "bth_plan" }
        var body: [String: JSONValue] = ["title": .string(title), "text": .string(words), "people": .array(people.map { .string($0) }), "key": .string(key)]
        if let about { body["decisionId"] = .string(about) }
        let made = try await client.board("threads", method: "POST", body: body)
        await loadBoard()
        return made["thread"]["id"].string
    }

    func post(_ text: String, to thread: String, asking: Bool, key: String) async throws -> AndySharedThread? {
        guard let client else { return await sharedThread(thread) }
        return AndySharedThread(try await client.board("threads/" + thread + "/posts", method: "POST", body: ["text": .string(text), "key": .string(key), "askAndy": .bool(asking)]))
    }

    func addPeople(_ people: [String], to thread: String) async throws -> AndySharedThread? {
        guard let client else { return await sharedThread(thread) }
        return AndySharedThread(try await client.board("threads/" + thread + "/people", method: "PUT", body: ["people": .array(people.map { .string($0) })]))
    }

    /// Whoever started it, or the owner, deletes it. Anyone else leaves.
    func leaveShared(_ thread: String) async throws {
        guard let client else { return }
        _ = try await client.board("threads/" + thread, method: "DELETE")
        await loadBoard()
    }

    private static let boardFixture = #"{"me":"owner","people":[{"id":"owner","name":"Morgan","tier":"owner"},{"id":"usr_sam","name":"Sam","tier":"developer"},{"id":"usr_kit","name":"Kit","tier":"moderator"}],"decisions":[{"id":"apr_release","runId":"run_waiting","threadId":"thr_release","revision":1,"title":"Merge PR #1234 into development?","summary":"Merges the exact tested revision after required checks pass. This does not deploy to production.","status":"pending","createdAt":"2026-12-30T17:00:00Z","targetLabel":"lakesidegamedev/example#1234","choices":[{"id":"approve","label":"Approve","style":"primary","requiresUnlock":true},{"id":"reject","label":"Reject","style":"destructive"}],"places":[{"kind":"app","person":"owner","seen":true},{"kind":"app","person":"usr_sam","seen":false},{"kind":"discord","label":"Studio","url":"https://discord.com/channels/1/2/3"}],"canDecide":true,"sharedWith":["usr_sam"]},{"id":"apr_done","runId":"run_done","threadId":"thr_done","revision":2,"title":"Close the old pull request?","summary":"A newer one replaced it.","status":"approved","createdAt":"2026-12-29T17:00:00Z","choices":[],"places":[{"kind":"app","person":"owner","seen":true},{"kind":"discord","label":"Studio","url":"https://discord.com/channels/1/2/4"}],"decidedBy":{"person":"usr_sam","name":"Sam","where":"discord"},"decidedAt":"2026-12-29T17:05:00Z","canDecide":false,"sharedWith":[]}],"threads":[{"id":"bth_plan","title":"Plan the weekend release","createdBy":"owner","members":["owner","usr_sam","andy"],"updatedAt":"2026-12-30T17:10:00Z","working":false,"unread":true,"last":{"author":"usr_sam","text":"I can test it on Saturday."}}]}"#
    private static let sharedFixture = #"{"thread":{"id":"bth_plan","title":"Plan the weekend release","createdBy":"owner","members":["owner","usr_sam","andy"],"updatedAt":"2026-12-30T17:10:00Z","working":false,"unread":true,"last":{"author":"usr_sam","text":"I can test it on Saturday."}},"posts":[{"id":"p1","author":"owner","text":"Can we ship this weekend?","at":"2026-12-30T17:00:00Z"},{"id":"p2","author":"andy","text":"Two checks are left. Both should finish tonight.","at":"2026-12-30T17:02:00Z"},{"id":"p3","author":"usr_sam","text":"I can test it on Saturday.","at":"2026-12-30T17:10:00Z"}]}"#

    // MARK: - Usage

    func loadUsage() async throws -> AndyUsageSummary {
        if fixtureMode {
            let sample = try JSONValue.parse(#"{"windows":{"24h":{"turns":28,"inputTokens":412000,"outputTokens":46000,"cachedTokens":295000,"cacheHitPct":71.6,"listPriceUsd":1.42,"failedTurns":0},"7d":{"turns":164,"inputTokens":2480000,"outputTokens":310000,"cachedTokens":1820000,"cacheHitPct":73.4,"listPriceUsd":8.91,"failedTurns":1}},"models":[{"provider":"google-ai-ultra","model":"gemini-helium","turns":84,"listPriceUsd":3.2,"cacheHitPct":76},{"provider":"claude","model":"claude-sonnet-5-6","turns":52,"listPriceUsd":4.1,"cacheHitPct":71},{"provider":"ollama-cloud","model":"deepseek-v4.1-flash","turns":28,"listPriceUsd":0.16,"cacheHitPct":64}],"quotas":[{"provider":"claude","period":"weekly","usedPct":42,"remainingPct":58,"state":"open"},{"provider":"google-ai-ultra","period":"daily","usedPct":68,"remainingPct":32,"state":"open"}],"note":"Preview data. Prices are public list prices, used to compare models."}"#)
            return AndyUsageSummary(sample)
        }
        guard let client else {
            throw AndyAPIError(status: 0, code: "offline", message: "Connect to Andy to view usage.", retryable: true)
        }
        let value = try await client.usage()
        return AndyUsageSummary(value)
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
            keep("widgets", value, from: client)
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
        if boardOnly { return await loadBoard() }
        async let overview: Void = refreshLiveOverview()
        async let waiting: Void = refreshAlerts()
        async let list: Void = loadCommands()
        async let models: Void = loadModels()
        async let watched: Void = refreshWatches()
        async let work: Void = refreshDesk()
        _ = await (overview, waiting, list, models, watched, work)
        if let selectedThreadID {
            await loadMessages(selectedThreadID)
        }
        for run in runs where run.status.isActive && runTasks[run.id] == nil {
            followLiveRun(runID: run.id, threadID: run.threadID)
        }
        flushOutbox()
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
        if boardOnly { return await loadBoard() }
        askedAt = Date()
        guard let client else { return }
        do {
            async let threadsAnswer = client.threads(limit: 50)
            async let runsAnswer = client.runs(status: "recent", limit: 50)
            let (threadsValue, runsValue) = try await (threadsAnswer, runsAnswer)
            let fetched = listed(threadsValue)
            takePins(fetched)
            // The list is only the newest ones. Pinned chats and the one on screen can be further back.
            let further = nonempty(threadsValue["nextCursor"]) == nil ? [] : keepers.subtracting(fetched.map(\.id))
            // Something typed while this loaded is not on the server's list yet.
            threads = threads.filter { Self.isLocal($0.id) } + fetched + threads.filter { further.contains($0.id) }
            runs = runs.filter { $0.id.hasPrefix("run_pending_") }
                + runsValue["items"].array.compactMap(AndyWire.run).sorted { $0.updatedAt > $1.updatedAt }
            heardRuns = true
            keep("threads", threadsValue, from: client)
            await refreshMain()
            await refreshKept(further, from: client)
            if let current = selectedThreadID, !threads.contains(where: { $0.id == current }) {
                selectedThreadID = nil
            }
            refreshThreadSummaries()
            copyRecent()
        } catch {
            lostTouch(error)
        }
    }

    /// Conversations that stay in the list however old they are.
    private var keepers: Set<String> {
        Set(pins.ids).union(opened).union(outbox.threadIDs).union([selectedThreadID].compactMap { $0 }).filter { !Self.isLocal($0) }
    }

    private func refreshKept(_ ids: Set<String>, from source: AndyAPIClient) async {
        var copies: [JSONValue] = []
        for id in ids.sorted().prefix(20) {
            do {
                let value = try await source.thread(id)
                guard source === client, let thread = AndyWire.thread(value) else { continue }
                if thread.archived, !opened.contains(id), selectedThreadID != id {
                    threads.removeAll { $0.id == id }
                } else {
                    upsertThread(thread)
                    copies.append(value)
                }
            } catch let error as AndyAPIError where error.status == 404 {
                threads.removeAll { $0.id == id }
                pins.remove(id)
                pins.save()
            } catch {
                return
            }
        }
        keep("kept", .object(["items": .array(copies)]), from: source)
    }

    /// Keeps a copy of the newest messages of recent chats, so they open at once and without a connection.
    private func copyRecent() {
        guard copyTask == nil, !fixtureMode, let source = client else { return }
        let wanted = (pins.sorted(threads).prefix(pins.ids.count) + threads.sorted { $0.updatedAt > $1.updatedAt }.prefix(8))
            .filter { !$0.archived && !Self.isLocal($0.id) }
        copyTask = Task(priority: .utility) { [weak self] in
            for thread in wanted {
                if let saved = AndyCache.savedAt("m-" + thread.id), saved > thread.updatedAt { continue }
                guard !Task.isCancelled, let page = try? await source.messages(threadID: thread.id, limit: 40) else { break }
                self?.keep("m-" + thread.id, page, from: source)
            }
            AndyCache.prune()
            if !Task.isCancelled { self?.copyTask = nil }
        }
    }

    /// Conversations whose history was read since the app started.
    private var readBefore: Set<String> = []

    private func loadMessages(_ threadID: String, reaching wanted: String? = nil) async {
        guard let client, !fixtureMode, !Self.isLocal(threadID) else { return }
        do {
            showCopy(of: threadID)
            var collected: [AndyMessage] = []
            var cursor: String? = nil
            var whole = false, passing = false
            while collected.count < 300 || (collected.count < 4000 && wanted.map { id in !collected.contains { $0.id == id } } ?? false) {
                let page = try await client.messages(threadID: threadID, before: cursor, limit: collected.isEmpty ? 40 : 100)
                if cursor == nil { keep("m-" + threadID, page, from: client) }
                let items = page["items"].array.compactMap(AndyWire.message)
                collected = items + collected
                // The newest page is enough to start reading.
                if cursor == nil, messages[threadID]?.isEmpty != false { messages[threadID] = collected }
                guard let next = nonempty(page["nextCursor"]), !items.isEmpty else {
                    whole = true
                    break
                }
                cursor = next
                // Read before in this session, the newest page is all that can be new, as long as it reaches what is here.
                if wanted == nil, readBefore.contains(threadID), let first = collected.first, messages[threadID]?.contains(where: { $0.id == first.id }) == true { break }
                // Somebody swiping past needs no more of it for now.
                if wanted == nil, selectedThreadID != threadID { passing = true; break }
            }
            if !passing { readBefore.insert(threadID) }
            if let existing = messages[threadID] {
                // Words sent while this page was on its way are newer than anything on it.
                let newest = collected.last?.at ?? .distantPast
                for message in existing where message.status == .streaming || message.id.hasPrefix("msg_pending_") || message.at > newest {
                    if !collected.contains(where: { $0.id == message.id }) {
                        collected.append(message)
                    }
                }
                // Older pages that were read before stay, or the place the owner is reading would vanish.
                if !whole, let first = collected.first {
                    let ids = Set(collected.map(\.id))
                    collected = existing.filter { $0.at < first.at && !ids.contains($0.id) } + collected
                }
            }
            if let wanted, !collected.contains(where: { $0.id == wanted }) {
                places.set(threadID, nil)
                showToast("That message is no longer there")
            }
            if messages[threadID] != collected { messages[threadID] = collected }
        } catch {
            // With nothing on screen the owner needs to know why.
            if messages[threadID]?.isEmpty == false || Self.isConnection(error) { lostTouch(error) } else { failLive(error) }
        }
    }

    private func upsertRun(_ run: AndyRun) {
        runs = ([run] + runs.filter { $0.id != run.id }).sorted { $0.updatedAt > $1.updatedAt }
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
            if self.isTerminal(runID: runID) { self.follows.ended(runID) }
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
        var arrived = false
        for (messageID, pending) in batch {
            var list = messages[pending.threadID] ?? []
            // More words for a reply already showing some change nothing else on screen.
            if let index = list.firstIndex(where: { $0.id == messageID }), list[index].status == .streaming,
               list[index].runID == pending.runID, !list[index].text.isEmpty {
                list[index].text += pending.text
                list[index].at = pending.at
                heldMessages[pending.threadID] = list
                liveTexts[messageID]?.show(list[index].text)
                arrived = true
                continue
            }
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
        if arrived { streamed.send() }
    }

    /// The box a row watches while its reply is still being written.
    func liveText(for message: AndyMessage) -> AndyLiveText {
        if let box = liveTexts[message.id] { return box }
        let box = AndyLiveText(message.text)
        liveTexts[message.id] = box
        return box
    }

    /// Keeps the boxes true after any other change to the messages.
    private func syncLiveText() {
        guard !liveTexts.isEmpty else { return }
        var still: [String: String] = [:]
        for list in heldMessages.values {
            for message in list where message.status == .streaming && liveTexts[message.id] != nil {
                still[message.id] = message.text
            }
        }
        liveTexts = liveTexts.filter { still[$0.key] != nil }
        for (id, box) in liveTexts { box.show(still[id] ?? "") }
    }

    #if DEBUG
    /// For tests: one event as the stream would deliver it, and the batch it waits in.
    func receive(_ name: String, _ data: [String: JSONValue], runID: String, threadID: String) {
        applyLiveEvent(AndyServerEvent(name: name, data: .object(data)), runID: runID, threadID: threadID)
    }

    func deliverSteps() {
        if stepsTask != nil { say() }
    }

    func deliverWords() {
        flushTask?.cancel()
        flushTask = nil
        flushDeltas()
    }
    #endif

    private func applyLiveEvent(_ event: AndyServerEvent, runID: String, threadID: String) {
        let data = event.data
        let eventAt = AndyWire.date(data["at"]) ?? Date()
        switch event.name {
        case "run.started":
            choosing.remove(runID)
            change(runID) { run in
                if run.status == .queued { run.status = .running }
                if let route = AndyWire.route(data["route"]) { run.route = route }
                run.updatedAt = eventAt
            }
            refreshThreadSummary(threadID)
        case "message.started":
            choosing.remove(runID)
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
            guard let step = AndyWire.step(data["step"]) else { break }
            change(runID) { run in
                run.progress.removeAll { $0.id.hasPrefix("step_opt_") }
                if let index = run.progress.lastIndex(where: { $0.id == step.id }) {
                    run.progress[index] = step
                } else {
                    run.progress = (run.progress + [step]).suffix(80)
                }
                run.updatedAt = eventAt
            }
        case "run.update":
            // He has gone back to work, so what he just wrote moves up between his steps.
            guard let step = AndyWire.step(data["step"]), runs.contains(where: { $0.id == runID }) else { break }
            if let messageID = nonempty(data["messageId"]) ?? streamingMessageIDs[runID] {
                pendingDeltas[messageID] = nil
                messages[threadID]?.removeAll { $0.id == messageID }
                streamingMessageIDs[runID] = nil
            }
            change(runID) { run in
                guard !run.progress.contains(where: { $0.id == step.id }) else { return }
                run.progress.removeAll { $0.id.hasPrefix("step_opt_") }
                run.progress.append(step)
            }
        case "run.note":
            guard let note = nonempty(data["note"]) else { break }
            change(runID) { $0.note = note }
        case "approval.requested":
            guard let approval = AndyWire.approval(data["approval"]), runs.contains(where: { $0.id == runID }) else { break }
            change(runID) { run in
                run.approval = approval
                run.status = .waiting
                run.updatedAt = eventAt
            }
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
        case "approval.resolved":
            guard let approvalID = nonempty(data["approvalId"]),
                  var approval = runs.first(where: { $0.id == runID })?.approval,
                  approval.id == approvalID else { break }
            let status = AndyApprovalStatus(rawValue: data["status"].string) ?? .withdrawn
            if approval.status == .pending && status != .pending {
                approval.revision += 1
            }
            approval.status = status
            change(runID) { run in
                run.approval = approval
                if run.status == .waiting && (status == .approved || status == .rejected) { run.status = .running }
                run.updatedAt = eventAt
            }
            refreshThreadSummary(threadID)
        case "run.completed":
            guard runs.contains(where: { $0.id == runID }) else { break }
            change(runID) { run in
                run.end(.done, at: eventAt)
                run.errorMessage = nil
                if let messageID = nonempty(data["messageId"]) { run.resultMessageID = messageID }
            }
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
            releaseQueued(threadID: threadID)
            catchUp(after: threadID)
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(3))
                self?.copyRecent()
            }
            if capabilities.dashboard { Task { [weak self] in await self?.loadWidgets() } }
        case "run.failed":
            guard runs.contains(where: { $0.id == runID }) else { break }
            change(runID) { run in
                run.end(.failed, at: eventAt)
                run.errorMessage = nonempty(data["error"]["message"]) ?? "Andy could not finish this run."
            }
            touchThread(threadID, at: eventAt)
            refreshThreadSummary(threadID)
            releaseQueued(threadID: threadID)
        case "run.cancelled":
            guard runs.contains(where: { $0.id == runID }) else { break }
            change(runID) { $0.end(.cancelled, at: eventAt) }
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
        guard let index = threads.firstIndex(where: { $0.id == threadID }) else { return }
        let thread = summed(threads[index])
        if thread != threads[index] { threads[index] = thread }
    }

    /// All of them in one change, so the screens are drawn again once and not once for each thread.
    private func refreshThreadSummaries() { threads = threads.map(summed) }

    private func summed(_ thread: AndyThread) -> AndyThread {
        var thread = thread
        let threadID = thread.id
        thread.pendingApprovalCount = runs.filter {
            $0.threadID == threadID && $0.approval?.status == .pending
        }.count
        thread.activeRunID = activeRun(in: threadID)?.id
        if let latest = messages[threadID]?.last(where: { $0.role == .andy && !$0.text.isEmpty }) {
            thread.preview = AndyText.plain(latest.text)
        }
        return thread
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
        if ProcessInfo.processInfo.arguments.contains("--desk") {
            connection?.capabilities.desk = true
            desk = AndyDesk.sample()
        }
        if ProcessInfo.processInfo.arguments.contains("--creator") {
            connection?.capabilities = AndyCapabilities(speech: true, attachments: true, steer: true, search: true, board: true)
        }
        if ProcessInfo.processInfo.arguments.contains("--board-only") { connection?.capabilities = AndyCapabilities(board: true, chat: false) }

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
        if ProcessInfo.processInfo.arguments.contains("--long-chat") {
            // Long and short answers by turns, so the rows differ in height as they do in a real chat.
            let past = (0..<120).map { (index: Int) -> AndyMessage in
                let answer = "Answer \(index) with enough words to fill more than one line on a phone."
                let owner = index % 2 == 0
                let text = owner ? "Question \(index)" : Array(repeating: answer, count: 1 + index % 7).joined(separator: "\n\n")
                return AndyMessage(id: "msg_past_\(index)", role: owner ? .owner : .andy, text: text, at: ago(minutes: 400 - index), status: .final, runID: nil)
            }
            messages["thr_brief"] = past + (messages["thr_brief"] ?? [])
        }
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
        if ProcessInfo.processInfo.arguments.contains("--low-plan") {
            planSeen = ""
            alerts += [
                AndyAlert(id: "al_plan_a", kind: "quota", severity: .info, title: "ollama-cloud is almost used up", summary: "", createdAt: now, updatedAt: now),
                AndyAlert(id: "al_plan_b", kind: "quota", severity: .warning, title: "Ollama Cloud quota warning",
                          summary: "Weekly reset: <t:\(Int(now.timeIntervalSince1970) + 200_000):R>", createdAt: now, updatedAt: now)
            ]
        }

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
    static let storageKey = "andy-drafts-v1"
    private static let maxEntries = 40
    private static let maxLength = 16_000

    private let defaults: UserDefaults?
    private var saveTask: Task<Void, Never>?
    @Published private var values: [String: String]

    init(defaults: UserDefaults? = .standard) {
        self.defaults = defaults
        if let saved = defaults?.dictionary(forKey: Self.storageKey) as? [String: String] {
            var loaded: [String: String] = [:]
            for (key, value) in saved where !value.isEmpty && !key.hasPrefix("thr_pending_") {
                loaded[key] = String(value.prefix(Self.maxLength))
                if loaded.count >= Self.maxEntries { break }
            }
            self.values = loaded
        } else {
            self.values = [:]
        }
    }

    subscript(threadID: String?) -> String {
        get { values[threadID ?? "home"] ?? "" }
        set {
            let key = threadID ?? "home"
            let trimmed = String(newValue.prefix(Self.maxLength))
            if (values[key] ?? "") != trimmed {
                values[key] = trimmed.isEmpty ? nil : trimmed
                scheduleSave()
            }
        }
    }

    private func scheduleSave() {
        guard defaults != nil else { return }
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }

    func flush() {
        guard let defaults else { return }
        saveTask?.cancel()
        saveTask = nil
        var out: [String: String] = [:]
        for (key, value) in values where !value.isEmpty && !key.hasPrefix("thr_pending_") {
            out[key] = String(value.prefix(Self.maxLength))
            if out.count >= Self.maxEntries { break }
        }
        if out.isEmpty { defaults.removeObject(forKey: Self.storageKey) }
        else { defaults.set(out, forKey: Self.storageKey) }
    }

    func clear() {
        saveTask?.cancel()
        saveTask = nil
        values = [:]
        defaults?.removeObject(forKey: Self.storageKey)
    }
}
