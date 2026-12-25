import SwiftUI

struct AndyChatView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var showThreads = false
    @State private var showAlerts = false
    @FocusState private var composing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                header
                alertChip
                conversation
            }
            .andyScreen(background: false)
            .toolbar(.hidden, for: .navigationBar)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                composer
            }
            .sheet(isPresented: $showThreads) {
                AndyThreadsSheet()
                    .environmentObject(store)
            }
            .sheet(isPresented: $showAlerts) {
                AndyAlertsSheet()
                    .environmentObject(store)
            }
            .onChange(of: store.focusComposerToken) { _, _ in
                store.selectedTab = .chat
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    composing = true
                }
            }
        }
    }

    private var header: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                headerButton(symbol: "line.3.horizontal", label: "Conversations", identifier: "andy-threads") {
                    AndyHaptics.light()
                    showThreads = true
                }
                Spacer(minLength: 4)
                HStack(spacing: 9) {
                    AndyMark(size: 30)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Andy")
                            .font(.system(.headline, design: .rounded).weight(.bold))
                            .foregroundStyle(AndyTheme.text)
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
            return run.progress.last(where: { $0.state == .running })?.label ?? "Working on it"
        }
        return "Ready"
    }

    private var headerStatusColor: Color {
        if store.needsYouCount > 0 { return AndyTheme.warning }
        if store.runningCount > 0 { return AndyTheme.healthy }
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
        return "\(visibleMessages.count)-\(lastLen)-\(runStatus)-\(stepCount)-\(lastStep)"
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

    private var composer: some View {
        VStack(spacing: 8) {
            if let error = store.lastError {
                errorBanner(error)
            }
            HStack(alignment: .bottom, spacing: 2) {
                Button {
                    AndyHaptics.light()
                    store.createThread()
                    composing = false
                } label: {
                    Image(systemName: "plus")
                        .font(.body.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                        .frame(width: 40, height: 42)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("New conversation")
                .accessibilityIdentifier("andy-composer-new")

                TextField("Message Andy", text: $store.draft, axis: .vertical)
                    .font(.body)
                    .foregroundStyle(AndyTheme.text)
                    .lineLimit(1...6)
                    .focused($composing)
                    .padding(.vertical, 11)
                    .accessibilityIdentifier("andy-composer")

                if let run = store.currentRun, run.status.isActive {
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
                    let empty = store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    Button {
                        submit()
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(empty ? AndyTheme.muted : AndyTheme.onAccent)
                            .frame(width: 36, height: 36)
                            .background(empty ? AndyTheme.raised : AndyTheme.accent, in: Circle())
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .frame(width: 42, height: 42)
                    .disabled(empty)
                    .accessibilityLabel("Send message")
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
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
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

    private func submit() {
        let trimmed = store.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, store.currentRun == nil else { return }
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

private struct AndyChatEmptyState: View {
    let onPrompt: (String) -> Void

    var body: some View {
        VStack(spacing: 14) {
            AndyMark(size: 58)
            Text("How can I help?")
                .font(.system(.title2, design: .rounded).weight(.bold))
                .foregroundStyle(AndyTheme.text)
            Text("Ask Andy about live services, tickets, releases, or open the live desktop.")
                .font(.callout)
                .foregroundStyle(AndyTheme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 8) {
                suggestion("What needs attention today?", icon: "sparkles", identifier: "andy-suggest-attention")
                suggestion("Status on all our tickets?", icon: "ticket", identifier: "andy-suggest-tickets")
                suggestion("Screenshot the live desktop", icon: "display", identifier: "andy-suggest-desktop")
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

private struct AndyMessageRow: View {
    let message: AndyMessage
    var completedSteps: [AndyProgressStep] = []
    var canContinue: Bool = false
    var onContinue: (() -> Void)? = nil
    @State private var showToolTrace = false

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

                if message.status == .failed || message.status == .cancelled {
                    HStack(spacing: 10) {
                        Text(message.status == .failed ? "Could not finish" : "Stopped")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(message.status == .failed ? AndyTheme.danger : AndyTheme.muted)
                        if canContinue, let onContinue {
                            Button("Continue", action: onContinue)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyTheme.accent)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(AndyTheme.accent.opacity(0.12), in: Capsule())
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("andy-continue-run")
                        }
                    }
                    .padding(.leading, message.status == .failed ? 12 : 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Andy said: \(message.text)")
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

/// Borderless, inline loading indicator: crisp spinner + plain-text shimmer
/// description of what Andy is doing, with graceful tool-call steps below.
private struct AndyInlineProgress: View {
    let run: AndyRun
    var hasStreamingText: Bool = false

    private var activeLabel: String {
        if run.status == .stopping {
            return "Stopping"
        }
        if let step = run.progress.last(where: { $0.state == .running }) {
            return step.label
        }
        if hasStreamingText {
            return "Writing reply"
        }
        if run.status == .queued {
            return "Thinking"
        }
        return "Working on it"
    }

    private var traceSteps: [AndyProgressStep] {
        guard !run.progress.isEmpty else { return [] }
        if run.progress.count == 1, run.progress[0].label == activeLabel {
            return []
        }
        return run.progress
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 9) {
                AndySpinner(tint: AndyTheme.accent, size: 15)
                AndyShimmerText(
                    text: activeLabel,
                    full: AndyTheme.text,
                    dim: AndyTheme.muted
                )
                .font(.subheadline.weight(.medium))
                .lineLimit(2)
                Spacer(minLength: 8)
                if !AndyMotion.frozen {
                    AndyElapsedLabel(since: run.startedAt)
                }
            }

            if !traceSteps.isEmpty {
                AndyToolTraceView(steps: traceSteps, maxCollapsed: 4, showGuide: true)
                    .padding(.leading, 7)
            }
        }
        .padding(.horizontal, 2)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Andy is working: \(activeLabel)")
        .accessibilityIdentifier("andy-working")
    }
}

private struct AndyElapsedLabel: View {
    let since: Date
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        TimelineView(.periodic(from: since, by: 1.0)) { context in
            let elapsed = max(0, Int(context.date.timeIntervalSince(since)))
            if elapsed >= 2 {
                Text(format(elapsed))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(AndyTheme.muted.opacity(0.75))
            }
        }
        .opacity(scenePhase == .active ? 1 : 0)
        .accessibilityHidden(true)
    }

    private func format(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds)s" }
        let mins = seconds / 60
        let secs = seconds % 60
        return "\(mins)m \(secs < 10 ? "0" : "")\(secs)s"
    }
}

private struct AndyThreadsSheet: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(store.threads) { thread in
                        Button {
                            AndyHaptics.light()
                            store.openThread(thread.id)
                            dismiss()
                        } label: {
                            HStack(alignment: .top, spacing: 11) {
                                AndyMark(size: 34)
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                                        Text(thread.title)
                                            .font(.callout.weight(.semibold))
                                            .foregroundStyle(AndyTheme.text)
                                            .lineLimit(1)
                                        Spacer(minLength: 8)
                                        Text(AndyFormat.relative(thread.updatedAt))
                                            .font(.caption2)
                                            .foregroundStyle(AndyTheme.muted)
                                    }
                                    Text(thread.preview)
                                        .font(.caption)
                                        .foregroundStyle(AndyTheme.muted)
                                        .lineLimit(2)
                                        .multilineTextAlignment(.leading)
                                    if thread.pendingApprovalCount > 0 {
                                        Label(
                                            thread.pendingApprovalCount == 1 ? "1 decision needs you" : "\(thread.pendingApprovalCount) decisions need you",
                                            systemImage: "hand.raised.fill"
                                        )
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(AndyTheme.warning)
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 3)
                                        .background(AndyTheme.warning.opacity(0.12), in: Capsule())
                                    }
                                }
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                thread.id == store.selectedThreadID ? AndyTheme.accentSoft : AndyTheme.surface,
                                in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .strokeBorder(
                                        thread.id == store.selectedThreadID ? AndyTheme.accent.opacity(0.35) : AndyTheme.border.opacity(0.7),
                                        lineWidth: 0.75
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("andy-thread-\(thread.id)")
                    }
                }
                .padding(16)
            }
            .andyScreen(background: true)
            .toolbarBackground(AndyTheme.background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationTitle("Conversations")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        AndyHaptics.light()
                        store.createThread()
                        dismiss()
                    } label: {
                        Label("New", systemImage: "square.and.pencil")
                    }
                    .accessibilityIdentifier("andy-sheet-new-chat")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(AndyTheme.background)
    }
}
