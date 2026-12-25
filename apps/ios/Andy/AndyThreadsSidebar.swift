import SwiftUI

/// Slide-over multi-issue threads sidebar showing top-level conversations
/// with nested sub-threads, Goal Mode badges, live spinners, and quick branch actions.
struct AndyThreadsSidebar: View {
    @EnvironmentObject private var store: AndyStore
    let onClose: () -> Void
    let onNewSubThread: () -> Void

    @State private var query = ""

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var visibleRoots: [AndyThread] {
        let roots = store.rootThreads
        guard !trimmedQuery.isEmpty else { return roots }
        return roots.filter { root in
            matches(root) || store.childThreads(of: root.id).contains(where: matches)
        }
    }

    private func matches(_ thread: AndyThread) -> Bool {
        thread.title.lowercased().contains(trimmedQuery)
            || thread.preview.lowercased().contains(trimmedQuery)
            || (thread.goal?.objective.lowercased().contains(trimmedQuery) == true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            topBar
            searchBar
            quickActions
            Divider().overlay(AndyTheme.hairline.opacity(0.75))

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    ForEach(visibleRoots) { root in
                        threadRow(root, isChild: false)

                        let children = store.childThreads(of: root.id).filter {
                            trimmedQuery.isEmpty || matches($0) || matches(root)
                        }
                        if !children.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(children) { child in
                                    threadRow(child, isChild: true)
                                }
                            }
                            .padding(.leading, 18)
                            .overlay(alignment: .leading) {
                                Capsule()
                                    .fill(AndyTheme.border.opacity(0.75))
                                    .frame(width: 1.5)
                                    .padding(.leading, 9)
                                    .padding(.vertical, 4)
                            }
                        }
                    }

                    if visibleRoots.isEmpty {
                        VStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .font(.title3)
                                .foregroundStyle(AndyTheme.muted)
                            Text("No matching threads")
                                .font(.callout.weight(.medium))
                                .foregroundStyle(AndyTheme.muted)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 36)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 12)
            }
        }
        .frame(maxWidth: 332, maxHeight: .infinity, alignment: .topLeading)
        .background(AndyTheme.background)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(AndyTheme.border.opacity(0.65))
                .frame(width: 0.75)
        }
        .shadow(color: Color.black.opacity(0.18), radius: 22, x: 6, y: 0)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-threads-sidebar")
    }

    private var topBar: some View {
        HStack(spacing: 10) {
            Text("Threads")
                .font(.system(.title3, design: .rounded).weight(.bold))
                .foregroundStyle(AndyTheme.text)
            Spacer(minLength: 4)
            Button {
                AndyHaptics.light()
                store.createThread()
                onClose()
            } label: {
                Image(systemName: "square.and.pencil")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AndyTheme.accent)
                    .frame(width: 34, height: 34)
                    .background(AndyTheme.accent.opacity(0.11), in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New conversation")
            .accessibilityIdentifier("andy-sheet-new-chat")

            Button {
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(AndyTheme.muted)
                    .frame(width: 32, height: 32)
                    .background(AndyTheme.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close sidebar")
            .accessibilityIdentifier("andy-sidebar-close")
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 8)
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.caption.weight(.medium))
                .foregroundStyle(AndyTheme.muted)
            TextField("Search threads & issues", text: $query)
                .font(.subheadline)
                .foregroundStyle(AndyTheme.text)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(AndyTheme.muted)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, 14)
        .padding(.bottom, 8)
    }

    private var quickActions: some View {
        HStack(spacing: 8) {
            Button {
                AndyHaptics.light()
                onClose()
                onNewSubThread()
            } label: {
                Label("Sub-thread", systemImage: "arrow.triangle.branch")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.text)
                    .frame(maxWidth: .infinity, minHeight: 34)
                    .background(AndyTheme.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .strokeBorder(AndyTheme.border.opacity(0.75), lineWidth: 0.75)
                    )
            }
            .buttonStyle(.plain)
            .disabled(store.selectedThreadID == nil)
            .accessibilityIdentifier("andy-sidebar-subthread")

            Button {
                guard let current = store.currentThread else { return }
                AndyHaptics.light()
                onClose()
                Task {
                    await store.createSubThread(
                        from: current.id,
                        title: "\(current.title) branch",
                        copyHistory: true
                    )
                }
            } label: {
                Label("Fork chat", systemImage: "point.3.filled.connected.trianglepath.dotted")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.text)
                    .frame(maxWidth: .infinity, minHeight: 34)
                    .background(AndyTheme.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .strokeBorder(AndyTheme.border.opacity(0.75), lineWidth: 0.75)
                    )
            }
            .buttonStyle(.plain)
            .disabled(store.selectedThreadID == nil)
            .accessibilityIdentifier("andy-sidebar-fork")
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 10)
    }

    private func threadRow(_ thread: AndyThread, isChild: Bool) -> some View {
        let selected = thread.id == store.selectedThreadID
        return Button {
            AndyHaptics.light()
            store.openThread(thread.id)
            onClose()
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .center, spacing: 7) {
                    if isChild {
                        Image(systemName: "arrow.turn.down.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AndyTheme.muted)
                    } else if thread.activeRunID != nil {
                        AndySpinner(tint: AndyTheme.accent, size: 13)
                    } else if thread.goal?.status == .active {
                        Image(systemName: "target")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyTheme.accent)
                    }

                    Text(thread.title)
                        .font((isChild ? Font.footnote : Font.callout).weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    Text(AndyFormat.relative(thread.updatedAt))
                        .font(.caption2)
                        .foregroundStyle(AndyTheme.muted)
                }

                if !thread.preview.isEmpty {
                    Text(thread.preview)
                        .font(.caption)
                        .foregroundStyle(AndyTheme.muted)
                        .lineLimit(isChild ? 1 : 2)
                        .multilineTextAlignment(.leading)
                }

                HStack(spacing: 6) {
                    if let goal = thread.goal, goal.status == .active || goal.status == .paused {
                        Label("Goal \(goal.turnsUsed)/\(goal.maxTurns)", systemImage: "target")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(goal.status.color)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(goal.status.color.opacity(0.12), in: Capsule())
                    }
                    if thread.pendingApprovalCount > 0 {
                        Label("\(thread.pendingApprovalCount) decision", systemImage: "hand.raised.fill")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AndyTheme.warning)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(AndyTheme.warning.opacity(0.12), in: Capsule())
                    }
                    if let badge = thread.shortModelBadge {
                        Text(badge)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(AndyTheme.muted)
                            .lineLimit(1)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(AndyTheme.raised, in: Capsule())
                    }
                }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, isChild ? 8 : 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                selected ? AndyTheme.accentSoft : AndyTheme.surface,
                in: RoundedRectangle(cornerRadius: isChild ? 12 : 15, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: isChild ? 12 : 15, style: .continuous)
                    .strokeBorder(
                        selected ? AndyTheme.accent.opacity(0.4) : AndyTheme.border.opacity(0.65),
                        lineWidth: 0.75
                    )
            )
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button {
                Task {
                    await store.createSubThread(
                        from: thread.id,
                        title: "Sub-issue: \(thread.title)",
                        copyHistory: false
                    )
                }
                onClose()
            } label: {
                Label("New sub-thread", systemImage: "arrow.triangle.branch")
            }
            Button {
                Task {
                    await store.createSubThread(
                        from: thread.id,
                        title: "\(thread.title) branch",
                        copyHistory: true
                    )
                }
                onClose()
            } label: {
                Label("Fork with history", systemImage: "point.3.filled.connected.trianglepath.dotted")
            }
            Button(role: .destructive) {
                Task { await store.archiveThread(thread.id) }
            } label: {
                Label("Archive", systemImage: "archivebox")
            }
        }
        .accessibilityIdentifier("andy-thread-\(thread.id)")
    }
}
