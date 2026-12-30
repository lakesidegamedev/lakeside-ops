import SwiftUI
import UIKit

struct AndyChatView: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var desktop: AndyDesktop
    let thread: AndyThread
    @State private var atBottom = true
    @State private var showNewThread = false

    private var run: AndyRun? { store.activeRun(in: thread.id) }
    private var messages: [AndyMessage] {
        (store.messages[thread.id] ?? []).filter { !($0.role == .andy && $0.text.isEmpty) }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    family
                    let rows = messages
                    let lastID = rows.last?.id
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, message in
                        VStack(alignment: .leading, spacing: 20) {
                            if AndyTimeMark.shows(message, after: index == 0 ? nil : rows[index - 1]) { AndyTimeMark(date: message.at) }
                            AndyMessageRow(
                                message: message,
                                run: finishedRun(message),
                                latest: message.id == lastID && run == nil,
                                store: store
                            )
                            .equatable()
                        }
                    }
                    if store.showsDesktop(in: thread.id) { AndyDesktopInline(threadID: thread.id).padding(.horizontal, -8) }
                    if let run {
                        if run.status != .waiting { AndyWorking(run: run) }
                        if let approval = run.approval, approval.status == .pending {
                            AndyApprovalCard(approval: approval).padding(.horizontal, -6)
                        }
                    }
                    if let failure { trouble(failure) }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 12)
                .background {
                    GeometryReader { area in
                        Color.clear.preference(key: AndyBottomKey.self, value: area.frame(in: .named("andy-chat")).maxY)
                    }
                }
            }
            .coordinateSpace(name: "andy-chat")
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .background {
                GeometryReader { area in
                    Color.clear.onPreferenceChange(AndyBottomKey.self) { bottom in
                        let near = bottom < area.size.height + 140
                        Task { @MainActor in if atBottom != near { atBottom = near } }
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 10) {
                    if !atBottom {
                        Button { withAnimation(.snappy) { proxy.scrollTo("end", anchor: .bottom) } } label: {
                            Image(systemName: "arrow.down").font(.system(size: 15, weight: .medium)).frame(width: 40, height: 40).andyGlass(radius: 20, interactive: true)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Latest")
                        .transition(.scale.combined(with: .opacity))
                    }
                    AndyComposer(drafts: store.drafts, threadID: thread.id)
                }
                .animation(.snappy(duration: 0.2), value: atBottom)
            }
            .onChange(of: tail) { _, _ in if atBottom { proxy.scrollTo("end", anchor: .bottom) } }
            .onChange(of: messages.last?.id) { _, _ in
                if messages.last?.role == .owner { withAnimation(.snappy) { proxy.scrollTo("end", anchor: .bottom) } }
            }
        }
        .sheet(isPresented: $showNewThread) { AndyNewThreadSheet(parent: thread) }
    }

    /// A run that ended without a word still has to say why.
    private var failure: String? {
        guard run == nil, messages.last?.role == .owner,
              let last = store.runs.first(where: { $0.threadID == thread.id }), last.status == .failed else { return nil }
        return last.errorMessage ?? "Andy could not finish this."
    }

    private func trouble(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(text).font(.subheadline).foregroundStyle(AndyTheme.danger).fixedSize(horizontal: false, vertical: true)
            Button("Try again") { Task { await store.send("/retry") } }
                .buttonStyle(AndyPill(solid: false))
                .accessibilityIdentifier("andy-retry")
        }
    }

    /// Changes whenever something is added at the end.
    private var tail: Int {
        var hash = Hasher()
        hash.combine(messages.last?.id)
        hash.combine(messages.last?.text.count)
        hash.combine(run?.progress.count)
        hash.combine(run?.status)
        hash.combine(store.showsDesktop(in: thread.id))
        return hash.finalize()
    }

    private func finishedRun(_ message: AndyMessage) -> AndyRun? {
        guard message.role == .andy, let run = store.run(for: message), !run.status.isActive else { return nil }
        return run
    }

    // MARK: Header

    private var header: some View {
        VStack(spacing: 9) {
            HStack(spacing: 8) {
                AndyRoundButton(symbol: "line.3.horizontal", label: "Threads", identifier: "andy-threads") { store.panel = .threads }
                Spacer(minLength: 0)
                Menu {
                    Button("Rename", systemImage: "pencil") {
                        store.drafts[thread.id] = "/title "
                        store.focusComposerToken += 1
                    }
                    Button("New linked thread", systemImage: "plus.bubble") { showNewThread = true }
                    Button("Branch with history", systemImage: "arrow.triangle.branch") {
                        Task { await store.createSubThread(from: thread.id, title: "\(thread.title) branch", copyHistory: true) }
                    }
                    Button("Show desktop", systemImage: "display") { store.desktopThreads.insert(thread.id) }
                    Divider()
                    Button("Archive", systemImage: "archivebox", role: .destructive) { Task { await store.archiveThread(thread.id) } }
                } label: {
                    HStack(spacing: 6) {
                        AndyOrb(size: 38, energy: run == nil ? 0 : 0.7, warm: run?.status == .waiting ? 1 : 0, alive: run != nil)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(thread.title.isEmpty ? "New conversation" : thread.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                            Text(status).font(.caption2).foregroundStyle(AndyTheme.muted).lineLimit(1)
                                .accessibilityIdentifier("andy-connection-mode")
                        }
                        Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(AndyTheme.muted).padding(.leading, 3)
                    }
                    .foregroundStyle(AndyTheme.text)
                    .padding(.leading, 4)
                    .padding(.trailing, 15)
                    .frame(height: 46)
                    .contentShape(Rectangle())
                    .andyGlass(radius: 23, interactive: true)
                }
                .accessibilityIdentifier("andy-thread-menu")
                Spacer(minLength: 0)
                AndyRoundButton(symbol: "square.and.pencil", label: "New conversation", identifier: "andy-new-chat") { store.createThread() }
            }
            .padding(.horizontal, 16)
            rail
            if let goal = thread.goal, goal.status == .active || goal.status == .paused { AndyGoalBanner(goal: goal).padding(.horizontal, 14) }
        }
        .padding(.top, 2)
        .padding(.bottom, 6)
        .background { AndyHeaderFade() }
    }

    private var status: String {
        guard let run else {
            var parts = [String]()
            if thread.fullAccess { parts.append("Full access") }
            if let model = thread.model { parts.append(AndyFormat.model(model)) }
            return parts.isEmpty ? "Ready" : parts.joined(separator: ", ")
        }
        switch run.status {
        case .waiting: return "Needs your answer"
        case .stopping: return "Stopping"
        default: return run.progress.last { $0.state == .running }?.label ?? "Working"
        }
    }

    /// Other threads that are doing something, one tap away.
    @ViewBuilder private var rail: some View {
        let others = store.railThreads(current: thread.id)
        if others.count > 1 {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 7) {
                    ForEach(others) { item in
                        let on = item.id == thread.id
                        let state = store.activeRun(in: item.id)?.status
                        Button {
                            AndyHaptics.light()
                            store.openThread(item.id)
                        } label: {
                            HStack(spacing: 7) {
                                Circle().fill(state == .waiting ? AndyTheme.warning : state != nil ? AndyTheme.accent : AndyTheme.border).frame(width: 7, height: 7)
                                Text(item.title).lineLimit(1)
                            }
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(on ? AndyTheme.text : AndyTheme.muted)
                            .padding(.horizontal, 13)
                            .frame(maxWidth: 190)
                            .frame(height: 35)
                            .andyGlass(radius: 18, interactive: true)
                            .overlay {
                                if on { Capsule().fill(AndyTheme.text.opacity(0.09)).allowsHitTesting(false) }
                            }
                            .overlay {
                                if on { Capsule().strokeBorder(AndyTheme.text.opacity(0.45), lineWidth: 1).allowsHitTesting(false) }
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("andy-rail-\(item.id)")
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    /// Where this conversation came from and what grew out of it.
    @ViewBuilder private var family: some View {
        let children = store.childThreads(of: thread.id)
        let parent = store.parentThread(of: thread)
        if parent != nil || !children.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                if let parent { link(parent, symbol: "arrow.turn.left.up", note: "Part of", identifier: "andy-parent-thread-link") }
                ForEach(children.prefix(3)) { child in
                    link(child, symbol: "arrow.triangle.branch", note: "Linked", identifier: "andy-chat-subthread-\(child.id)")
                }
            }
        }
    }

    private func link(_ target: AndyThread, symbol: String, note: String, identifier: String) -> some View {
        Button { store.openThread(target.id) } label: {
            HStack(spacing: 8) {
                Image(systemName: symbol).font(.caption)
                Text("\(note): \(target.title)").lineLimit(1)
            }
            .font(.footnote)
            .foregroundStyle(AndyTheme.muted)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

private struct AndyBottomKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// Text fades out under the floating buttons instead of colliding with them.
struct AndyHeaderFade: View {
    var body: some View {
        LinearGradient(
            stops: [
                .init(color: AndyTheme.background, location: 0),
                .init(color: AndyTheme.background.opacity(0.97), location: 0.84),
                .init(color: AndyTheme.background.opacity(0), location: 1)
            ],
            startPoint: .top,
            endPoint: .bottom
        )
        .padding(.bottom, -14)
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }
}

/// What Andy is doing right now, with the finished steps above it.
struct AndyWorking: View {
    let run: AndyRun

    private var current: AndyProgressStep? { run.progress.last { $0.state == .running } }
    private var done: [AndyProgressStep] { run.progress.filter { $0.state == .done || $0.state == .failed } }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            AndyStepList(steps: done, collapsed: 3)
            HStack(spacing: 11) {
                AndySpinner(size: 17)
                AndyShimmerText(text: current?.label ?? (run.status == .stopping ? "Stopping" : "Thinking"))
                    .font(.subheadline)
                    .lineLimit(2)
                AndyElapsed(since: run.startedAt).font(.footnote).foregroundStyle(AndyTheme.muted)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-working")
    }
}

struct AndyStepList: View {
    let steps: [AndyProgressStep]
    var collapsed = 3
    @State private var expanded = false

    var body: some View {
        let hidden = expanded ? 0 : max(0, steps.count - collapsed)
        VStack(alignment: .leading, spacing: 7) {
            if hidden > 0 {
                Button { withAnimation(.snappy(duration: 0.2)) { expanded = true } } label: {
                    Text("\(hidden) earlier \(hidden == 1 ? "step" : "steps")")
                        .font(.footnote).foregroundStyle(AndyTheme.muted).padding(.leading, 26).frame(minHeight: 28).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            ForEach(steps.dropFirst(hidden)) { step in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: step.state == .failed ? "exclamationmark" : step.state == .stopped ? "minus" : "checkmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(step.state == .failed ? AndyTheme.danger : AndyTheme.accent)
                        .frame(width: 16)
                    Text(step.label).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

struct AndyMessageRow: View, Equatable {
    let message: AndyMessage
    let run: AndyRun?
    let latest: Bool
    /// Held for its actions only. Observing it would redraw every message.
    let store: AndyStore
    @State private var showSteps = false
    @State private var copied = false

    static func == (left: AndyMessageRow, right: AndyMessageRow) -> Bool {
        left.message == right.message && left.run == right.run && left.latest == right.latest
    }

    var body: some View {
        if message.role == .owner { owner } else { andy }
    }

    private var owner: some View {
        HStack {
            Spacer(minLength: 54)
            VStack(alignment: .trailing, spacing: 6) {
                ForEach(Array(AndyBlockParser.parse(message.text).enumerated()), id: \.offset) { _, block in
                    if case .image = block {
                        AndyMarkdown(text: imageText(block)).frame(maxWidth: 230)
                    }
                }
                if !ownerText.isEmpty {
                    Text(ownerText)
                        .font(.body)
                        .lineSpacing(3)
                        .textSelection(.enabled)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .background(AndyTheme.ownerBubble, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(ownerText)")
    }

    /// The owner's words exactly as typed, without the photo links.
    private var ownerText: String {
        message.text.components(separatedBy: "\n")
            .filter { !($0.hasPrefix("![") && $0.contains("](https://")) }
            .joined(separator: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func imageText(_ block: AndyBlock) -> String {
        if case .image(let alt, let url) = block { return "![\(alt)](\(url.absoluteString))" }
        return ""
    }

    private var andy: some View {
        VStack(alignment: .leading, spacing: 11) {
            if let run, !run.progress.isEmpty {
                Button { withAnimation(.snappy(duration: 0.22)) { showSteps.toggle() } } label: {
                    HStack(spacing: 6) {
                        Text(summary(run))
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(showSteps ? 90 : 0))
                    }
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
                    .frame(minHeight: 28)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("andy-steps")
                if showSteps { AndyStepList(steps: run.progress, collapsed: 40) }
            }
            AndyMarkdown(
                text: message.text,
                streaming: message.status == .streaming,
                onChoose: latest ? { [store] answer in Task { await store.send(answer) } } : nil
            )
            if message.status == .failed || message.status == .cancelled {
                HStack(spacing: 10) {
                    Text(message.status == .failed ? "This did not finish." : "Stopped.").font(.footnote).foregroundStyle(message.status == .failed ? AndyTheme.danger : AndyTheme.muted)
                    if latest {
                        Button("Carry on") { Task { await store.send("/continue") } }
                            .buttonStyle(AndyPill(solid: false))
                            .accessibilityIdentifier("andy-continue-run")
                    }
                }
            }
            if message.status != .streaming { actions }
            if let approval = run?.approval, approval.status != .pending { AndyApprovalCard(approval: approval, compact: true) }
        }
        .accessibilityElement(children: .contain)
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { copy() }
            Button("Branch from here", systemImage: "arrow.triangle.branch") { branch() }
        }
    }

    private func summary(_ run: AndyRun) -> String {
        let count = run.progress.count
        let steps = "\(count) \(count == 1 ? "step" : "steps")"
        guard let end = run.endedAt else { return steps }
        let seconds = Int(end.timeIntervalSince(run.startedAt))
        guard seconds >= 1 else { return steps }
        return "\(steps) in \(seconds < 60 ? "\(seconds)s" : AndyFormat.minutes(TimeInterval(seconds)))"
    }

    private var actions: some View {
        HStack(spacing: 2) {
            action(copied ? "checkmark" : "doc.on.doc", "Copy", "andy-copy-msg") { copy() }
            if latest {
                action("arrow.triangle.branch", "Branch from here", "andy-branch-msg") { branch() }
            }
        }
        .padding(.leading, -10)
        .padding(.vertical, -6)
    }

    private func action(_ symbol: String, _ label: String, _ identifier: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Image(systemName: symbol).font(.system(size: 13)).foregroundStyle(AndyTheme.muted).frame(width: 38, height: 34).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    private func branch() {
        guard let threadID = store.selectedThreadID else { return }
        let title = (store.currentThread?.title ?? "Conversation") + " branch"
        Task { await store.createSubThread(from: threadID, title: title, copyHistory: true) }
    }

    private func copy() {
        UIPasteboard.general.string = message.text
        AndyHaptics.light()
        copied = true
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.4))
            copied = false
        }
    }
}

struct AndyTimeMark: View {
    let date: Date

    var body: some View {
        Text(label)
            .font(.caption)
            .foregroundStyle(AndyTheme.muted)
            .frame(maxWidth: .infinity)
    }

    private var label: String {
        if Calendar.current.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute())
    }

    static func shows(_ message: AndyMessage, after previous: AndyMessage?) -> Bool {
        guard let previous else { return !Calendar.current.isDateInToday(message.at) }
        return message.at.timeIntervalSince(previous.at) > 45 * 60
    }
}

/// The goal in one line, with its checklist and controls a tap away.
private struct AndyGoalBanner: View {
    @EnvironmentObject private var store: AndyStore
    let goal: AndyGoal
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            Button { withAnimation(.snappy(duration: 0.24)) { expanded.toggle() } } label: {
                HStack(spacing: 11) {
                    ZStack {
                        Circle().stroke(AndyTheme.border, lineWidth: 2.4)
                        Circle().trim(from: 0, to: min(1, CGFloat(goal.turnsUsed) / CGFloat(max(1, goal.maxTurns))))
                            .stroke(AndyTheme.accent, style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                    }
                    .frame(width: 18, height: 18)
                    Text(goal.objective).font(.footnote.weight(.medium)).lineLimit(expanded ? 4 : 1).multilineTextAlignment(.leading)
                    Spacer(minLength: 6)
                    Text(goal.status == .paused ? "Paused" : "\(goal.turnsUsed) of \(goal.maxTurns)")
                        .font(.footnote).foregroundStyle(AndyTheme.muted).monospacedDigit()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                ForEach(goal.subgoals) { item in
                    HStack(alignment: .firstTextBaseline, spacing: 11) {
                        Image(systemName: item.done ? "checkmark" : "circle").font(.system(size: 10, weight: .semibold)).frame(width: 18)
                            .foregroundStyle(item.done ? AndyTheme.healthy : AndyTheme.muted)
                        Text(item.text).font(.footnote).foregroundStyle(item.done ? AndyTheme.muted : AndyTheme.text)
                    }
                }
                HStack(spacing: 8) {
                    Button(goal.status == .paused ? "Resume" : "Pause") { Task { await store.send(goal.status == .paused ? "/goal resume" : "/goal pause") } }
                    Button("Clear goal") { Task { await store.send("/goal clear") } }
                }
                .buttonStyle(AndyPill(solid: false))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .andyGlass(radius: 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-goal-banner")
    }
}

private struct AndyNewThreadSheet: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss
    let parent: AndyThread
    @State private var title = ""
    @State private var prompt = ""
    @State private var history = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("New linked thread").font(.title3.weight(.semibold))
            TextField("What is it about?", text: $title)
                .padding(15).background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .accessibilityIdentifier("andy-subthread-title-field")
            TextField("First message (optional)", text: $prompt, axis: .vertical)
                .lineLimit(2...5)
                .padding(15).background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            Toggle("Bring this conversation's history", isOn: $history).tint(AndyTheme.toggle).font(.callout)
            Button("Start") {
                dismiss()
                Task { await store.createSubThread(from: parent.id, title: title, copyHistory: history, prompt: prompt.isEmpty ? nil : prompt) }
            }
            .buttonStyle(AndyPill(wide: true))
        }
        .padding(22)
        .frame(maxHeight: .infinity, alignment: .top)
        .foregroundStyle(AndyTheme.text)
        .presentationDetents([.height(370)])
        .presentationDragIndicator(.visible)
        .presentationBackground(AndyTheme.solid)
        .presentationCornerRadius(34)
    }
}
