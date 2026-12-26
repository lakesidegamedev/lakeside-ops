import SwiftUI
import UIKit

struct AndyChatView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var showSidebar = false
    @State private var showAlerts = false
    @State private var showNewSubThread = false
    @State private var subThreadTitle = ""
    @State private var subThreadCopyHistory = false
    @State private var subThreadPrompt = ""
    @FocusState private var composing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationStack {
            ZStack(alignment: .leading) {
                VStack(spacing: 0) {
                    header
                    threadLinksBar
                    goalBanner
                    alertChip
                    conversation
                }
                .andyScreen(background: false)
                .toolbar(.hidden, for: .navigationBar)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    composerArea
                }

                if showSidebar {
                    Color.black.opacity(0.32)
                        .ignoresSafeArea()
                        .onTapGesture { closeSidebar() }
                        .transition(.opacity)
                        .zIndex(1)

                    AndyThreadsSidebar(
                        onClose: { closeSidebar() },
                        onNewSubThread: {
                            subThreadTitle = ""
                            subThreadCopyHistory = false
                            subThreadPrompt = ""
                            showNewSubThread = true
                        }
                    )
                    .environmentObject(store)
                    .transition(.move(edge: .leading))
                    .zIndex(2)
                }
            }
            .animation(reduceMotion ? nil : .spring(response: 0.30, dampingFraction: 0.88), value: showSidebar)
            .sheet(isPresented: $showAlerts) {
                AndyAlertsSheet()
                    .environmentObject(store)
            }
            .sheet(isPresented: $showNewSubThread) {
                newSubThreadSheet
            }
            .onChange(of: store.focusComposerToken) { _, _ in
                store.selectedTab = .chat
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    composing = true
                }
            }
        }
    }

    private func openSidebar() {
        composing = false
        showSidebar = true
    }

    private func closeSidebar() {
        showSidebar = false
    }

    // MARK: - Header

    private var header: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                headerButton(symbol: "line.3.horizontal", label: "Conversations", identifier: "andy-threads") {
                    AndyHaptics.light()
                    openSidebar()
                }
                Spacer(minLength: 4)
                HStack(spacing: 9) {
                    AndyMark(size: 30)
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Text("Andy")
                                .font(.system(.headline, design: .rounded).weight(.bold))
                                .foregroundStyle(AndyTheme.text)
                            if let badge = store.currentThread?.shortModelBadge {
                                Text(badge)
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(AndyTheme.accent)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(AndyTheme.accent.opacity(0.11), in: Capsule())
                                    .lineLimit(1)
                            }
                        }
                        HStack(spacing: 5) {
                            Circle()
                                .fill(headerStatusColor)
                                .frame(width: 6, height: 6)
                                .accessibilityHidden(true)
                            Text(headerStatusText)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(headerStatusColor)
                                .lineLimit(1)
                                .accessibilityIdentifier("andy-connection-mode")
                        }
                    }
                }
                Spacer(minLength: 4)
                headerButton(symbol: "square.and.pencil", label: "New conversation", identifier: "andy-new-chat") {
                    AndyHaptics.light()
                    store.createThread()
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, 9)

            Rectangle()
                .fill(AndyTheme.hairline.opacity(0.6))
                .frame(height: 0.5)
        }
    }

    private var headerStatusText: String {
        if store.connection?.isPreview == true { return "Preview data" }
        if store.needsYouCount > 0 {
            return store.needsYouCount == 1 ? "Needs your decision" : "\(store.needsYouCount) decisions need you"
        }
        if let run = store.currentRun, run.status == .running || run.status == .queued || run.status == .stopping {
            if run.status == .stopping { return "Stopping" }
            if !run.phaseLabel.isEmpty { return run.phaseLabel }
            return run.progress.last(where: { $0.state == .running })?.label ?? "Working on it"
        }
        if let goal = store.currentThread?.goal, goal.status == .active {
            return "Goal Mode · Turn \(goal.turnsUsed)/\(goal.maxTurns)"
        }
        return "Ready"
    }

    private var headerStatusColor: Color {
        if store.needsYouCount > 0 { return AndyTheme.warning }
        if store.runningCount > 0 { return AndyTheme.healthy }
        if store.currentThread?.goal?.status == .active { return AndyTheme.accent }
        return AndyTheme.muted
    }

    private func headerButton(symbol: String, label: String, identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(AndyTheme.text)
                .frame(width: 38, height: 38)
                .background(AndyTheme.surface, in: Circle())
                .overlay(Circle().strokeBorder(AndyTheme.border.opacity(0.7), lineWidth: 0.75))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    // MARK: - Multi-Issue Thread Strip in Chat

    @ViewBuilder private var threadLinksBar: some View {
        if let thread = store.currentThread {
            let parent = store.parentThread(of: thread)
            let children = store.childThreads(of: thread.id)
            if parent != nil || !children.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 7) {
                        if let parent {
                            Button {
                                AndyHaptics.light()
                                store.openThread(parent.id)
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: "arrow.uturn.left")
                                        .font(.caption2.weight(.bold))
                                    Text(parent.title)
                                        .font(.caption.weight(.semibold))
                                        .lineLimit(1)
                                }
                                .foregroundStyle(AndyTheme.accent)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(AndyTheme.accent.opacity(0.10), in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("andy-parent-thread-link")
                        }

                        ForEach(children) { child in
                            Button {
                                AndyHaptics.light()
                                store.openThread(child.id)
                            } label: {
                                HStack(spacing: 5) {
                                    if child.activeRunID != nil {
                                        AndySpinner(tint: AndyTheme.accent, size: 10)
                                    } else {
                                        Image(systemName: "arrow.triangle.branch")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(AndyTheme.muted)
                                    }
                                    Text(child.title)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(AndyTheme.text)
                                        .lineLimit(1)
                                    if child.pendingApprovalCount > 0 {
                                        Text("\(child.pendingApprovalCount)")
                                            .font(.system(size: 10, weight: .bold))
                                            .foregroundStyle(AndyTheme.warning)
                                    }
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(AndyTheme.surface, in: Capsule())
                                .overlay(Capsule().strokeBorder(AndyTheme.border.opacity(0.75), lineWidth: 0.75))
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("andy-chat-subthread-\(child.id)")
                        }

                        Button {
                            AndyHaptics.light()
                            subThreadTitle = ""
                            subThreadCopyHistory = false
                            subThreadPrompt = ""
                            showNewSubThread = true
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "plus")
                                    .font(.caption2.weight(.bold))
                                Text("Thread")
                                    .font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(AndyTheme.muted)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(AndyTheme.raised, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("andy-chat-new-subthread")
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 7)
                }
                .overlay(alignment: .bottom) {
                    Rectangle()
                        .fill(AndyTheme.hairline.opacity(0.55))
                        .frame(height: 0.5)
                }
            }
        }
    }

    // MARK: - Goal Mode Banner

    @ViewBuilder private var goalBanner: some View {
        if let goal = store.currentThread?.goal {
            AndyGoalBanner(
                goal: goal,
                onPauseResume: {
                    AndyHaptics.light()
                    let cmd = goal.status == .active ? "/goal pause" : "/goal resume"
                    Task { await store.runCommand(cmd) }
                },
                onAddCriterion: {
                    store.draft = "/subgoal "
                    composing = true
                },
                onClear: {
                    AndyHaptics.light()
                    Task { await store.runCommand("/goal clear") }
                }
            )
            .padding(.horizontal, 16)
            .padding(.top, 8)
        }
    }

    // MARK: - Alert Chip

    @ViewBuilder private var alertChip: some View {
        if store.alertCount > 0 {
            HStack {
                Spacer(minLength: 0)
                Button {
                    AndyHaptics.light()
                    showAlerts = true
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "bell.badge.fill")
                            .font(.caption.weight(.semibold))
                            .accessibilityHidden(true)
                        Text(store.alertCount == 1 ? "1 active alert" : "\(store.alertCount) active alerts")
                            .font(.caption.weight(.semibold))
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .accessibilityHidden(true)
                    }
                    .foregroundStyle(AndyTheme.warning)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(AndyTheme.warning.opacity(0.10), in: Capsule())
                    .overlay(Capsule().strokeBorder(AndyTheme.warning.opacity(0.24), lineWidth: 0.75))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(store.alertCount) active alerts. Open alerts.")
                .accessibilityIdentifier("andy-alert-chip")
                Spacer(minLength: 0)
            }
            .padding(.top, 8)
            .padding(.bottom, 2)
        }
    }

    // MARK: - Conversation

    private var visibleMessages: [AndyMessage] {
        store.currentMessages.filter { !($0.status == .streaming && $0.text.isEmpty) }
    }

    private var timelineRows: [TimelineRow] {
        let visible = visibleMessages
        return visible.enumerated().map { index, message in
            TimelineRow(message: message, previous: index > 0 ? visible[index - 1] : nil)
        }
    }

    private var streamingScrollKey: String {
        let lastLen = visibleMessages.last?.text.count ?? 0
        let runStatus = store.currentRun?.status.rawValue ?? ""
        let stepCount = store.currentRun?.progress.count ?? 0
        let lastStep = store.currentRun?.progress.last?.label ?? ""
        let summary = store.currentRun?.statusSummary ?? ""
        let phase = store.currentRun?.phaseLabel ?? ""
        return "\(visibleMessages.count)-\(lastLen)-\(runStatus)-\(stepCount)-\(lastStep)-\(summary)-\(phase)"
    }

    private var hasStreamingAssistantText: Bool {
        visibleMessages.contains { $0.role == .andy && $0.status == .streaming && !$0.text.isEmpty }
    }

    private var conversation: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if visibleMessages.isEmpty && store.currentRun == nil {
                        AndyChatEmptyState { prompt in
                            AndyHaptics.light()
                            Task { await store.send(prompt) }
                        }
                    }

                    ForEach(timelineRows) { row in
                        if AndyTimeMark.shows(row.message, after: row.previous) {
                            AndyTimeMark(date: row.message.at)
                        }
                        let linkedRun = row.message.role == .andy ? store.run(for: row.message) : nil
                        let completedSteps = (linkedRun != nil && linkedRun?.status.isActive == false)
                            ? (linkedRun?.progress ?? [])
                            : []
                        AndyMessageRow(
                            message: row.message,
                            completedSteps: completedSteps,
                            canContinue: store.currentRun == nil
                                && row.message.id == visibleMessages.last?.id
                                && row.message.status == .failed
                                && !row.message.text.isEmpty,
                            onContinue: {
                                AndyHaptics.light()
                                Task { await store.send("Continue from where you left off.") }
                            },
                            onBranch: {
                                AndyHaptics.light()
                                subThreadTitle = ""
                                subThreadCopyHistory = true
                                subThreadPrompt = ""
                                showNewSubThread = true
                            }
                        )
                        .id("msg-\(row.message.id)")
                    }

                    if let run = store.currentRun {
                        if let approval = run.approval, approval.status == .pending {
                            AndyApprovalCard(approval: approval)
                                .id("approval-\(approval.id)")
                        }
                        if run.status == .running || run.status == .queued || run.status == .stopping {
                            AndyInlineProgress(run: run, hasStreamingText: hasStreamingAssistantText)
                                .id("working-\(run.id)")
                        }
                    }

                    Color.clear
                        .frame(height: 4)
                        .id("andy-chat-end")
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 14)
            }
            .scrollDismissesKeyboard(.interactively)
            .onAppear { scrollToEnd(proxy, animated: false) }
            .onChange(of: streamingScrollKey) { _, _ in scrollToEnd(proxy) }
            .onChange(of: store.selectedThreadID) { _, _ in scrollToEnd(proxy, animated: false) }
        }
    }

    // MARK: - Slash Palette + Composer

    private var slashQuery: String? {
        let trimmed = store.draft.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("/") else { return nil }
        return String(trimmed.dropFirst())
    }

    private var composerArea: some View {
        VStack(spacing: 8) {
            if let toast = store.statusToast {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(AndyTheme.healthy)
                    Text(toast)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(AndyTheme.text)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .andyGlass(radius: 16)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }

            if let error = store.lastError {
                errorBanner(error)
            }

            if let query = slashQuery {
                AndySlashPalette(
                    commands: store.commands,
                    query: query,
                    isBusy: store.currentRun?.status.isActive == true,
                    onPickCommand: { cmd in
                        AndyHaptics.light()
                        if cmd.instant && cmd.argHint.isEmpty && cmd.choices.isEmpty {
                            store.draft = ""
                            composing = false
                            Task { await store.runCommand("/\(cmd.name)") }
                        } else {
                            store.draft = "/\(cmd.name) "
                            composing = true
                        }
                    },
                    onPickChoice: { cmd, choice in
                        AndyHaptics.light()
                        store.draft = ""
                        composing = false
                        Task { await store.runCommand("/\(cmd.name) \(choice)") }
                    }
                )
            }

            composer
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    private var composer: some View {
        let trimmed = store.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let isActiveRun = store.currentRun?.status.isActive == true
        let canSendSlashWhileBusy = isActiveRun && trimmed.hasPrefix("/")
        return HStack(alignment: .bottom, spacing: 2) {
            Button {
                AndyHaptics.light()
                if store.draft.trimmingCharacters(in: .whitespaces).hasPrefix("/") {
                    store.draft = ""
                } else {
                    store.draft = "/"
                    composing = true
                }
            } label: {
                Text("/")
                    .font(.system(.callout, design: .monospaced).weight(.bold))
                    .foregroundStyle(slashQuery != nil ? AndyTheme.accent : AndyTheme.muted)
                    .frame(width: 38, height: 42)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Slash commands")
            .accessibilityIdentifier("andy-slash-button")

            TextField(
                isActiveRun ? "Type /steer or /command…" : "Message Andy or type /",
                text: $store.draft,
                axis: .vertical
            )
            .font(.body)
            .foregroundStyle(AndyTheme.text)
            .lineLimit(1...6)
            .focused($composing)
            .padding(.vertical, 11)
            .accessibilityIdentifier("andy-composer")

            if let run = store.currentRun, run.status.isActive, !canSendSlashWhileBusy {
                Button {
                    AndyHaptics.medium()
                    store.stop(runID: run.id)
                    composing = false
                } label: {
                    Image(systemName: "stop.fill")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(AndyTheme.onAccent)
                        .frame(width: 36, height: 36)
                        .background(AndyTheme.accent, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .frame(width: 42, height: 42)
                .accessibilityLabel("Stop Andy")
                .accessibilityIdentifier("andy-stop")
            } else {
                let empty = trimmed.isEmpty
                Button {
                    submit()
                } label: {
                    Image(systemName: canSendSlashWhileBusy ? "arrow.triangle.turn.up.right.diamond.fill" : "arrow.up")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(empty ? AndyTheme.muted : AndyTheme.onAccent)
                        .frame(width: 36, height: 36)
                        .background(empty ? AndyTheme.raised : AndyTheme.accent, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .frame(width: 42, height: 42)
                .disabled(empty)
                .accessibilityLabel(canSendSlashWhileBusy ? "Run slash command" : "Send message")
                .accessibilityIdentifier("andy-send")
            }
        }
        .padding(.horizontal, 4)
        .frame(minHeight: 46)
        .andyGlass(radius: 24)
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(
                    composing ? AndyTheme.accent.opacity(0.45) : Color.clear,
                    lineWidth: 1
                )
        )
        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: composing)
    }

    private func errorBanner(_ error: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(AndyTheme.warning)
                .accessibilityHidden(true)
            Text(error)
                .font(.caption)
                .foregroundStyle(AndyTheme.text)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button {
                store.clearError()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(AndyTheme.muted)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss error")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(AndyTheme.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityIdentifier("andy-error")
    }

    private var newSubThreadSheet: some View {
        NavigationStack {
            Form {
                Section("Issue / Sub-Thread Title") {
                    TextField("e.g. Worker retry timeout", text: $subThreadTitle)
                        .accessibilityIdentifier("andy-subthread-title-field")
                }
                Section("Context") {
                    Toggle("Copy conversation history (Fork)", isOn: $subThreadCopyHistory)
                }
                Section("First message (optional)") {
                    TextField("Ask Andy to start right away…", text: $subThreadPrompt, axis: .vertical)
                        .lineLimit(2...5)
                }
            }
            .navigationTitle("New Sub-Thread")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { showNewSubThread = false }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        guard let parentID = store.selectedThreadID else { return }
                        let title = subThreadTitle.trimmingCharacters(in: .whitespacesAndNewlines)
                        let prompt = subThreadPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
                        let copy = subThreadCopyHistory
                        showNewSubThread = false
                        Task {
                            await store.createSubThread(
                                from: parentID,
                                title: title.isEmpty ? (copy ? "Branched thread" : "New sub-thread") : title,
                                copyHistory: copy,
                                prompt: prompt.isEmpty ? nil : prompt
                            )
                        }
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func submit() {
        let trimmed = store.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if !trimmed.hasPrefix("/"), store.currentRun != nil { return }
        AndyHaptics.light()
        store.draft = ""
        composing = false
        Task { await store.send(trimmed) }
    }

    private func scrollToEnd(_ proxy: ScrollViewProxy, animated: Bool = true) {
        let work = { proxy.scrollTo("andy-chat-end", anchor: .bottom) }
        if animated && !reduceMotion {
            withAnimation(.easeOut(duration: 0.18), work)
        } else {
            work()
        }
    }
}

private struct TimelineRow: Identifiable {
    let message: AndyMessage
    let previous: AndyMessage?
    var id: String { message.id }
}

// MARK: - Goal Mode Banner

private struct AndyGoalBanner: View {
    let goal: AndyGoal
    let onPauseResume: () -> Void
    let onAddCriterion: () -> Void
    let onClear: () -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 8) {
                Image(systemName: "target")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(goal.status.color)
                Text("GOAL MODE")
                    .font(.caption2.weight(.bold))
                    .tracking(0.5)
                    .foregroundStyle(goal.status.color)
                Text("· Turn \(goal.turnsUsed)/\(goal.maxTurns)")
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(AndyTheme.muted)
                Spacer(minLength: 4)
                Button {
                    withAnimation(.easeOut(duration: 0.18)) { expanded.toggle() }
                } label: {
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(AndyTheme.muted)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
            }

            Text(goal.objective)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(AndyTheme.text)
                .lineLimit(expanded ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)

            if expanded {
                if !goal.subgoals.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(goal.subgoals) { item in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                                    .font(.caption2)
                                    .foregroundStyle(item.done ? AndyTheme.healthy : AndyTheme.muted)
                                Text(item.text)
                                    .font(.caption)
                                    .foregroundStyle(item.done ? AndyTheme.muted : AndyTheme.text)
                                    .strikethrough(item.done)
                            }
                        }
                    }
                    .padding(.top, 2)
                }

                HStack(spacing: 8) {
                    if goal.status == .active || goal.status == .paused {
                        Button(action: onPauseResume) {
                            Label(goal.status == .active ? "Pause" : "Resume", systemImage: goal.status == .active ? "pause.fill" : "play.fill")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyTheme.accent)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 5)
                                .background(AndyTheme.accent.opacity(0.11), in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                    Button(action: onAddCriterion) {
                        Label("Criterion", systemImage: "plus")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AndyTheme.text)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(AndyTheme.raised, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    Spacer(minLength: 4)
                    Button("Clear", action: onClear)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(AndyTheme.muted)
                        .buttonStyle(.plain)
                }
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(goal.status.color.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(goal.status.color.opacity(0.24), lineWidth: 0.75)
        )
        .accessibilityIdentifier("andy-goal-banner")
    }
}

// MARK: - Native Slash Command Palette

private struct AndySlashPalette: View {
    let commands: [AndySlashCommand]
    let query: String
    let isBusy: Bool
    let onPickCommand: (AndySlashCommand) -> Void
    let onPickChoice: (AndySlashCommand, String) -> Void

    private var parsed: (head: String, hasSpace: Bool, argFilter: String) {
        if let idx = query.firstIndex(of: " ") {
            let head = String(query[..<idx]).lowercased()
            let arg = String(query[query.index(after: idx)...]).trimmingCharacters(in: .whitespaces).lowercased()
            return (head, true, arg)
        }
        return (query.lowercased(), false, "")
    }

    private var filtered: [AndySlashCommand] {
        let p = parsed
        let list = commands.filter { cmd in
            if isBusy && !cmd.worksWhileBusy { return false }
            if p.head.isEmpty { return true }
            if p.hasSpace { return cmd.name == p.head }
            return cmd.name.contains(p.head) || cmd.category.lowercased().contains(p.head) || cmd.description.lowercased().contains(p.head)
        }
        return Array(list.prefix(8))
    }

    var body: some View {
        if !filtered.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                if parsed.hasSpace, let exact = filtered.first, !exact.choices.isEmpty {
                    let matchingChoices = exact.choices.filter {
                        parsed.argFilter.isEmpty || $0.lowercased().contains(parsed.argFilter)
                    }
                    if !matchingChoices.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(matchingChoices, id: \.self) { choice in
                                    Button {
                                        onPickChoice(exact, choice)
                                    } label: {
                                        Text(choice)
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(AndyTheme.accent)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 6)
                                            .background(AndyTheme.accent.opacity(0.11), in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                        }
                    }
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(filtered) { cmd in
                                Button {
                                    onPickCommand(cmd)
                                } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: cmd.icon)
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(AndyTheme.accent)
                                            .frame(width: 26, height: 26)
                                            .background(AndyTheme.accent.opacity(0.10), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                        VStack(alignment: .leading, spacing: 1) {
                                            HStack(spacing: 6) {
                                                Text("/\(cmd.name)")
                                                    .font(.subheadline.weight(.semibold))
                                                    .foregroundStyle(AndyTheme.text)
                                                if !cmd.argHint.isEmpty {
                                                    Text(cmd.argHint)
                                                        .font(.caption2)
                                                        .foregroundStyle(AndyTheme.muted)
                                                        .lineLimit(1)
                                                }
                                            }
                                            Text(cmd.description)
                                                .font(.caption2)
                                                .foregroundStyle(AndyTheme.muted)
                                                .lineLimit(1)
                                        }
                                        Spacer(minLength: 4)
                                        Text(cmd.category)
                                            .font(.system(size: 10, weight: .semibold))
                                            .foregroundStyle(AndyTheme.muted)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(AndyTheme.raised, in: Capsule())
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 7)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("andy-slash-\(cmd.name)")
                            }
                        }
                        .padding(.vertical, 5)
                    }
                    .frame(maxHeight: 240)
                }
            }
            .andyGlass(radius: 18)
            .accessibilityIdentifier("andy-slash-palette")
        }
    }
}

// MARK: - Empty State

private struct AndyChatEmptyState: View {
    let onPrompt: (String) -> Void

    var body: some View {
        VStack(spacing: 14) {
            AndyMark(size: 58)
            Text("How can I help?")
                .font(.system(.title2, design: .rounded).weight(.bold))
                .foregroundStyle(AndyTheme.text)
            Text("Ask Andy anything, type / for native commands, or launch Goal Mode.")
                .font(.callout)
                .foregroundStyle(AndyTheme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 8) {
                suggestion("What needs attention today?", icon: "sparkles", identifier: "andy-suggest-attention")
                suggestion("/tickets", icon: "ticket", identifier: "andy-suggest-tickets")
                suggestion("/desktop", icon: "display", identifier: "andy-suggest-desktop")
            }
            .padding(.top, 8)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
        .padding(.top, 42)
    }

    private func suggestion(_ text: String, icon: String, identifier: String) -> some View {
        Button {
            onPrompt(text)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.accent)
                    .frame(width: 28, height: 28)
                    .background(AndyTheme.accent.opacity(0.10), in: Circle())
                Text(text)
                    .font(.callout.weight(.medium))
                    .foregroundStyle(AndyTheme.text)
                Spacer(minLength: 4)
                Image(systemName: "arrow.up.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(AndyTheme.muted.opacity(0.75))
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: 360, minHeight: 46)
            .andyCard(radius: 16)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

// MARK: - Message Row with Easy Copy + Branch

private struct AndyMessageRow: View {
    let message: AndyMessage
    var completedSteps: [AndyProgressStep] = []
    var canContinue: Bool = false
    var onContinue: (() -> Void)? = nil
    var onBranch: (() -> Void)? = nil
    @State private var showToolTrace = false
    @State private var copied = false

    var body: some View {
        if message.role == .owner {
            HStack {
                Spacer(minLength: 44)
                Text(message.text)
                    .font(.callout)
                    .foregroundStyle(AndyTheme.ownerInk)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        AndyTheme.ownerBubble,
                        in: RoundedRectangle(cornerRadius: 20, style: .continuous)
                    )
                    .textSelection(.enabled)
                    .contextMenu {
                        Button {
                            copyMessage()
                        } label: {
                            Label("Copy", systemImage: "doc.on.doc")
                        }
                        if let onBranch {
                            Button(action: onBranch) {
                                Label("Branch into sub-thread", systemImage: "arrow.triangle.branch")
                            }
                        }
                    }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("You said: \(message.text)")
        } else {
            VStack(alignment: .leading, spacing: 7) {
                if !completedSteps.isEmpty {
                    completedStepsHeader
                }

                HStack(alignment: .top, spacing: 10) {
                    if message.status == .failed {
                        Capsule()
                            .fill(AndyTheme.danger.opacity(0.6))
                            .frame(width: 2.5)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        AndyMarkdown(text: message.text, streaming: message.status == .streaming)
                            .font(.callout)
                            .foregroundStyle(AndyTheme.text)

                        if message.status == .streaming {
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(AndyTheme.accent)
                                    .frame(width: 6, height: 6)
                                Text("Streaming")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(AndyTheme.muted)
                            }
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        }
                    }
                }
                .padding(.horizontal, 2)
                .contextMenu {
                    Button {
                        copyMessage()
                    } label: {
                        Label("Copy reply", systemImage: "doc.on.doc")
                    }
                    if let onBranch {
                        Button(action: onBranch) {
                            Label("Branch into sub-thread", systemImage: "arrow.triangle.branch")
                        }
                    }
                }

                if message.status != .streaming && !message.text.isEmpty {
                    HStack(spacing: 12) {
                        Button {
                            copyMessage()
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                                    .font(.caption2.weight(.semibold))
                                Text(copied ? "Copied" : "Copy")
                                    .font(.caption2.weight(.semibold))
                            }
                            .foregroundStyle(copied ? AndyTheme.healthy : AndyTheme.muted)
                            .padding(.vertical, 3)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("andy-copy-msg")

                        if let onBranch {
                            Button(action: onBranch) {
                                HStack(spacing: 4) {
                                    Image(systemName: "arrow.triangle.branch")
                                        .font(.caption2.weight(.semibold))
                                    Text("Thread")
                                        .font(.caption2.weight(.semibold))
                                }
                                .foregroundStyle(AndyTheme.muted)
                                .padding(.vertical, 3)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("andy-branch-msg")
                        }

                        if message.status == .failed || message.status == .cancelled {
                            Text(message.status == .failed ? "Could not finish" : "Stopped")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(message.status == .failed ? AndyTheme.danger : AndyTheme.muted)
                        }

                        if canContinue, let onContinue {
                            Button("Continue", action: onContinue)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyTheme.accent)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 3)
                                .background(AndyTheme.accent.opacity(0.12), in: Capsule())
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("andy-continue-run")
                        }

                        Spacer(minLength: 0)
                    }
                    .padding(.leading, message.status == .failed ? 12 : 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Andy said: \(message.text)")
        }
    }

    private func copyMessage() {
        UIPasteboard.general.string = message.text
        AndyHaptics.light()
        copied = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) {
            copied = false
        }
    }

    private var completedStepsHeader: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.easeOut(duration: 0.18)) { showToolTrace.toggle() }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "checkmark")
                        .font(.system(size: 9.5, weight: .bold))
                        .foregroundStyle(AndyTheme.healthy)
                    Text("\(completedSteps.count) \(completedSteps.count == 1 ? "step" : "steps")")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                    Image(systemName: showToolTrace ? "chevron.up" : "chevron.down")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(AndyTheme.muted.opacity(0.75))
                }
                .padding(.vertical, 2)
            }
            .buttonStyle(.plain)

            if showToolTrace {
                AndyToolTraceView(steps: completedSteps, maxCollapsed: 8, showGuide: true)
                    .padding(.leading, 4)
                    .padding(.bottom, 2)
            }
        }
        .padding(.horizontal, 2)
    }
}

// MARK: - Inline Loading Progress

private struct AndyInlineProgress: View {
    let run: AndyRun
    var hasStreamingText: Bool = false
    @State private var showSteps = false

    private var headerTitle: String {
        if run.status == .stopping {
            return "Stopping"
        }
        if hasStreamingText {
            return "Writing reply"
        }
        if run.status == .queued && run.statusSummary.isEmpty && run.phaseLabel.isEmpty {
            return "Thinking"
        }
        return "Working on it"
    }

    private var briefDescription: String {
        run.statusSummary.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var phaseText: String {
        let trimmed = run.phaseLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }
        if let active = run.progress.last(where: { $0.state == .running })?.label,
           !active.isEmpty,
           active.caseInsensitiveCompare(headerTitle) != .orderedSame {
            return active
        }
        if let last = run.progress.last?.label,
           !last.isEmpty,
           last.caseInsensitiveCompare(headerTitle) != .orderedSame {
            return last
        }
        return ""
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .center, spacing: 8) {
                AndySpinner(tint: AndyTheme.accent, size: 15)
                AndyShimmerText(
                    text: headerTitle,
                    full: AndyTheme.text,
                    dim: AndyTheme.muted
                )
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
            }

            if !briefDescription.isEmpty {
                Text(briefDescription)
                    .font(.callout)
                    .foregroundStyle(AndyTheme.text.opacity(0.92))
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("andy-working-summary")
            }

            HStack(alignment: .firstTextBaseline, spacing: 6) {
                AndyStartedFooter(phase: phaseText, since: run.startedAt)
                if run.progress.count > 1 {
                    Button {
                        withAnimation(.easeOut(duration: 0.18)) { showSteps.toggle() }
                    } label: {
                        HStack(spacing: 3) {
                            Text("· \(run.progress.count) steps")
                                .font(.caption.weight(.medium))
                            Image(systemName: showSteps ? "chevron.up" : "chevron.down")
                                .font(.system(size: 9, weight: .semibold))
                        }
                        .foregroundStyle(AndyTheme.muted.opacity(0.85))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-working-steps-toggle")
                }
            }

            if showSteps && !run.progress.isEmpty {
                AndyToolTraceView(steps: run.progress, maxCollapsed: 6, showGuide: true)
                    .padding(.leading, 4)
                    .padding(.top, 3)
            }
        }
        .padding(.horizontal, 2)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityText)
        .accessibilityIdentifier("andy-working")
    }

    private var accessibilityText: String {
        var parts = ["Andy is \(headerTitle.lowercased())"]
        if !briefDescription.isEmpty { parts.append(briefDescription) }
        if !phaseText.isEmpty { parts.append(phaseText) }
        return parts.joined(separator: ". ")
    }
}

private struct AndyStartedFooter: View {
    let phase: String
    let since: Date
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        TimelineView(.periodic(from: since, by: 1.0)) { context in
            let started = AndyMotion.frozen ? "" : startedText(now: context.date)
            let line = combinedLine(started: started)
            if !line.isEmpty {
                Text(line)
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("andy-working-phase")
            }
        }
        .opacity(scenePhase == .active ? 1 : 0.85)
    }

    private func combinedLine(started: String) -> String {
        if !phase.isEmpty && !started.isEmpty {
            return "\(phase) · \(started)"
        }
        if !phase.isEmpty {
            return phase
        }
        return started
    }

    private func startedText(now: Date) -> String {
        let elapsed = max(0, Int(now.timeIntervalSince(since)))
        if elapsed < 5 { return "Started just now" }
        if elapsed < 60 { return "Started \(elapsed)s ago" }
        let mins = elapsed / 60
        if mins == 1 { return "Started 1 minute ago" }
        if mins < 60 { return "Started \(mins) minutes ago" }
        let hours = mins / 60
        return hours == 1 ? "Started 1 hour ago" : "Started \(hours) hours ago"
    }
}
