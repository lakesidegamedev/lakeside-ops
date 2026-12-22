import SwiftUI

struct AndyChatView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var draft = ""
    @State private var showThreads = false
    @FocusState private var composing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                header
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
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            AndyMark(size: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text("Andy")
                    .font(.system(.largeTitle, design: .rounded).weight(.bold))
                    .foregroundStyle(AndyTheme.text)
                Text(store.connection?.isPreview == true ? "Preview data" : "Staff assistant")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(AndyTheme.muted)
                    .accessibilityIdentifier("andy-connection-mode")
            }
            Spacer(minLength: 8)
            headerButton(symbol: "square.and.pencil", label: "New conversation", identifier: "andy-new-chat") {
                store.createThread()
            }
            headerButton(symbol: "list.bullet", label: "Conversations", identifier: "andy-threads") {
                showThreads = true
            }
        }
        .padding(.horizontal, 18)
        .padding(.top, 8)
        .padding(.bottom, 10)
    }

    private func headerButton(symbol: String, label: String, identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.callout.weight(.semibold))
                .foregroundStyle(AndyTheme.text)
                .frame(width: 44, height: 44)
                .background(AndyTheme.card.opacity(0.72), in: Circle())
                .overlay(Circle().strokeBorder(AndyTheme.border.opacity(0.45), lineWidth: 0.75))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    private var conversation: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if let thread = store.currentThread, !thread.title.isEmpty, thread.title != "New conversation" {
                        Text(thread.title)
                            .font(.caption.weight(.semibold))
                            .textCase(.uppercase)
                            .tracking(0.7)
                            .foregroundStyle(AndyTheme.muted)
                            .padding(.top, 4)
                            .accessibilityAddTraits(.isHeader)
                    }

                    let visible = store.currentMessages.filter { !($0.status == .streaming && $0.text.isEmpty) }
                    if visible.isEmpty && store.currentRun == nil {
                        AndyChatEmptyState()
                    }

                    ForEach(visible) { message in
                        AndyMessageRow(message: message)
                            .id(message.id)
                    }

                    if let run = store.currentRun {
                        if let approval = run.approval, approval.status == .pending {
                            AndyApprovalCard(approval: approval)
                                .id("approval-\(approval.id)")
                        }
                        if run.status == .running || run.status == .queued || run.status == .stopping {
                            AndyWorkingRow(run: run)
                                .id("working-\(run.id)")
                        }
                    }

                    Color.clear
                        .frame(height: 1)
                        .id("andy-chat-end")
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .onAppear { scrollToEnd(proxy, animated: false) }
            .onChange(of: store.currentMessages.count) { _, _ in scrollToEnd(proxy) }
            .onChange(of: store.currentRun?.status) { _, _ in scrollToEnd(proxy) }
            .onChange(of: store.selectedThreadID) { _, _ in scrollToEnd(proxy, animated: false) }
        }
    }

    private var composer: some View {
        VStack(spacing: 6) {
            if let error = store.lastError {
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
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Dismiss error")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(AndyTheme.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .accessibilityIdentifier("andy-error")
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Message Andy", text: $draft, axis: .vertical)
                    .font(.body)
                    .foregroundStyle(AndyTheme.text)
                    .lineLimit(1...5)
                    .focused($composing)
                    .padding(.leading, 6)
                    .padding(.vertical, 8)
                    .accessibilityIdentifier("andy-composer")
                if let run = store.currentRun, run.status.isActive {
                    Button {
                        store.stop(runID: run.id)
                        composing = false
                    } label: {
                        Image(systemName: "stop.fill")
                            .font(.footnote.weight(.bold))
                            .foregroundStyle(AndyTheme.onAccent)
                            .frame(width: 40, height: 40)
                            .background(AndyTheme.accent, in: Circle())
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop Andy")
                    .accessibilityIdentifier("andy-stop")
                } else {
                    Button {
                        submit()
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.callout.weight(.bold))
                            .foregroundStyle(AndyTheme.onAccent)
                            .frame(width: 40, height: 40)
                            .background(
                                draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? AndyTheme.raised : AndyTheme.accent,
                                in: Circle()
                            )
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Send message")
                    .accessibilityIdentifier("andy-send")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .andyGlass(radius: 24)
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
    }

    private func submit() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, store.currentRun == nil else { return }
        draft = ""
        composing = false
        Task { await store.send(trimmed) }
    }

    private func scrollToEnd(_ proxy: ScrollViewProxy, animated: Bool = true) {
        let work = { proxy.scrollTo("andy-chat-end", anchor: .bottom) }
        if animated && !reduceMotion {
            withAnimation(.easeOut(duration: 0.22), work)
        } else {
            work()
        }
    }
}

private struct AndyChatEmptyState: View {
    var body: some View {
        VStack(spacing: 14) {
            AndyMark(size: 56)
            Text("Ask Andy anything")
                .font(.system(.title3, design: .rounded).weight(.bold))
                .foregroundStyle(AndyTheme.text)
            Text("Andy can check live services, trace a problem, or prepare a fix. Anything that needs your approval appears here first.")
                .font(.callout)
                .foregroundStyle(AndyTheme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.top, 46)
    }
}

private struct AndyMessageRow: View {
    let message: AndyMessage

    var body: some View {
        if message.role == .owner {
            HStack {
                Spacer(minLength: 46)
                VStack(alignment: .trailing, spacing: 4) {
                    Text(message.text)
                        .font(.callout)
                        .foregroundStyle(AndyTheme.onAccent)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(
                            LinearGradient(
                                colors: [AndyTheme.accent, AndyTheme.selection],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            ),
                            in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                        )
                        .textSelection(.enabled)
                    Text(AndyFormat.time(message.at))
                        .font(.caption2)
                        .foregroundStyle(AndyTheme.muted)
                        .padding(.trailing, 4)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("You said: \(message.text)")
        } else {
            HStack(alignment: .top, spacing: 9) {
                AndyMark(size: 28)
                VStack(alignment: .leading, spacing: 4) {
                    Text(attributed(message.text))
                        .font(.callout)
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .padding(.horizontal, 13)
                        .padding(.vertical, 10)
                        .background(AndyTheme.card.opacity(0.9), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .strokeBorder(
                                    message.status == .failed ? AndyTheme.danger.opacity(0.35) : AndyTheme.border.opacity(0.38),
                                    lineWidth: 0.75
                                )
                        )
                    HStack(spacing: 6) {
                        Text("Andy")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AndyTheme.muted)
                        Text(AndyFormat.time(message.at))
                            .font(.caption2)
                            .foregroundStyle(AndyTheme.muted)
                        if message.status == .failed {
                            Text("Failed")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyTheme.danger)
                        } else if message.status == .cancelled {
                            Text("Stopped")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyTheme.muted)
                        }
                    }
                    .padding(.leading, 4)
                }
                Spacer(minLength: 16)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Andy said: \(message.text)")
        }
    }

    private func attributed(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text)) ?? AttributedString(text)
    }
}

private struct AndyWorkingRow: View {
    let run: AndyRun
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulsing = false

    private var label: String {
        if let step = run.progress.last(where: { $0.state == .running }) {
            return step.label
        }
        return "Working on your request"
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ProgressView()
                .controlSize(.small)
                .tint(AndyTheme.accent)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(label)
                    .font(.callout.weight(.medium))
                    .foregroundStyle(AndyTheme.text)
                    .opacity(pulsing && !reduceMotion ? 0.62 : 1)
                Text("Andy is working. Use the stop button to cancel.")
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 16)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("andy-working")
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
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
                            store.openThread(thread.id)
                            dismiss()
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Text(thread.title)
                                        .font(.callout.weight(.semibold))
                                        .foregroundStyle(AndyTheme.text)
                                        .lineLimit(1)
                                    Spacer(minLength: 8)
                                    if thread.pendingApprovalCount > 0 {
                                        Text("\(thread.pendingApprovalCount) needs you")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(AndyTheme.warning)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 3)
                                            .background(AndyTheme.warning.opacity(0.12), in: Capsule())
                                    }
                                    Text(AndyFormat.relative(thread.updatedAt))
                                        .font(.caption2)
                                        .foregroundStyle(AndyTheme.muted)
                                }
                                Text(thread.preview)
                                    .font(.caption)
                                    .foregroundStyle(AndyTheme.muted)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                thread.id == store.selectedThreadID ? AndyTheme.selection.opacity(0.14) : AndyTheme.card.opacity(0.88),
                                in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .strokeBorder(
                                        thread.id == store.selectedThreadID ? AndyTheme.selection.opacity(0.38) : AndyTheme.border.opacity(0.4),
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
            .andyScreen()
            .navigationTitle("Conversations")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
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
    }
}
