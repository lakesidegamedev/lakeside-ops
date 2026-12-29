import SwiftUI

/// Every conversation. Live ones are cards that show what is happening and can
/// be answered in place; the rest is a quiet list.
struct AndyThreadsView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var searching = false
    @State private var query = ""
    @FocusState private var focused: Bool

    private var live: [AndyThread] {
        store.threads.filter { !$0.archived && store.activeRun(in: $0.id) != nil }.sorted { rank($0) < rank($1) }
    }

    private func rank(_ thread: AndyThread) -> Int {
        if store.usesDesktop(thread.id) { return 0 }
        return store.activeRun(in: thread.id)?.status == .waiting ? 1 : 2
    }

    private var earlier: [AndyThread] {
        let rest = store.threads.filter { !$0.archived && store.activeRun(in: $0.id) == nil }.sorted { $0.updatedAt > $1.updatedAt }
        return matching(rest)
    }

    private func matching(_ list: [AndyThread]) -> [AndyThread] {
        let text = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !text.isEmpty else { return list }
        return list.filter { $0.title.lowercased().contains(text) || $0.preview.lowercased().contains(text) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                cards
                list
                HStack(spacing: 9) {
                    Button { store.panel = .activity } label: { Label("All work", systemImage: "clock.arrow.circlepath") }
                        .accessibilityIdentifier("andy-open-activity")
                    Button { store.panel = .settings } label: { Label("Settings", systemImage: "gearshape") }
                        .accessibilityIdentifier("andy-open-settings")
                }
                .buttonStyle(AndyPill(solid: false, wide: true))
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 30)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.refreshAll() }
        .safeAreaInset(edge: .top, spacing: 0) { header }
        .background { AndyVeil(energy: live.isEmpty ? 0 : 0.25) }
        .foregroundStyle(AndyTheme.text)
    }

    private var header: some View {
        VStack(spacing: 10) {
            HStack(spacing: 9) {
                AndyRoundButton(symbol: "chevron.left", label: "Back", identifier: "andy-threads-close") { store.panel = nil }
                Text("Threads").font(.system(size: 28, weight: .regular)).tracking(-0.8).padding(.leading, 4)
                Spacer()
                AndyRoundButton(symbol: searching ? "xmark" : "magnifyingglass", label: searching ? "Close search" : "Search", identifier: "andy-threads-search") {
                    withAnimation(.snappy) { searching.toggle() }
                    query = ""
                    focused = searching
                }
                AndyRoundButton(symbol: "plus", label: "New conversation", identifier: "andy-threads-new", bright: true) { store.createThread() }
            }
            if searching {
                TextField("Search titles and replies", text: $query)
                    .focused($focused)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 17)
                    .frame(height: 46)
                    .andyGlass(radius: 23)
                    .accessibilityIdentifier("andy-threads-query")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 2)
        .padding(.bottom, 8)
        .background { AndyHeaderFade() }
    }

    @ViewBuilder private var cards: some View {
        let shown = matching(live)
        if !shown.isEmpty {
            // There is one desktop, so one card shows it.
            let wide = shown.first { store.usesDesktop($0.id) }
            let small = shown.filter { $0.id != wide?.id }
            VStack(spacing: 10) {
                if let wide { card(wide, desktop: true) }
                LazyVGrid(columns: small.count == 1 ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                    ForEach(small) { card($0, desktop: false) }
                }
            }
        }
    }

    private func card(_ thread: AndyThread, desktop: Bool) -> some View {
        let run = store.activeRun(in: thread.id)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 9) {
                AndyStateRing(status: run?.status, size: 17)
                Text(thread.title).font(.callout.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 0)
                if let run, run.status != .waiting { AndyElapsed(since: run.startedAt).font(.caption).foregroundStyle(AndyTheme.muted) }
            }
            if desktop {
                AndyDesktopScreen(place: .card).clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous)).allowsHitTesting(false)
            }
            Text(detail(thread, run)).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(3).multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let goal = thread.goal, goal.status == .active, run?.status != .waiting {
                VStack(alignment: .leading, spacing: 6) {
                    ProgressView(value: min(1, Double(goal.turnsUsed) / Double(max(1, goal.maxTurns)))).tint(AndyTheme.accent)
                    Text("Turn \(goal.turnsUsed) of \(goal.maxTurns)").font(.caption).foregroundStyle(AndyTheme.muted)
                }
            }
            if let approval = run?.approval, approval.status == .pending {
                Text("Review").font(.footnote.weight(.semibold)).foregroundStyle(AndyTheme.onPrimary)
                    .frame(maxWidth: .infinity, minHeight: 34).background(AndyTheme.primary, in: Capsule())
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .contentShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .andyCard(radius: 26)
        .onTapGesture {
            AndyHaptics.light()
            store.openThread(thread.id)
        }
        .contextMenu { menu(thread) }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("andy-thread-\(thread.id)")
    }

    private func detail(_ thread: AndyThread, _ run: AndyRun?) -> String {
        if let approval = run?.approval, approval.status == .pending { return approval.smart.headline }
        if let step = run?.progress.last(where: { $0.state == .running }) { return step.label }
        return thread.goal?.objective ?? thread.preview
    }

    @ViewBuilder private var list: some View {
        let items = earlier
        if items.isEmpty {
            if !query.isEmpty { Text("Nothing matches \"\(query)\".").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.horizontal, 6) }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if !live.isEmpty { Text("Earlier").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.bottom, 6) }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(items) { thread in
                        Button {
                            AndyHaptics.light()
                            store.openThread(thread.id)
                        } label: { line(thread) }
                        .buttonStyle(.plain)
                        .contextMenu { menu(thread) }
                        .accessibilityIdentifier("andy-thread-\(thread.id)")
                    }
                }
            }
            .padding(.horizontal, 6)
        }
    }

    private func line(_ thread: AndyThread) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(thread.title.isEmpty ? "New conversation" : thread.title).font(.callout.weight(.medium)).lineLimit(1)
                Text(thread.preview).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                if let parent = store.parentThread(of: thread) {
                    Label(parent.title, systemImage: "arrow.triangle.branch").font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            Text(AndyFormat.relative(thread.updatedAt)).font(.caption).foregroundStyle(AndyTheme.muted)
        }
        .padding(.vertical, 11)
        .overlay(alignment: .top) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
        .contentShape(Rectangle())
    }

    @ViewBuilder private func menu(_ thread: AndyThread) -> some View {
        Button("Open", systemImage: "bubble.left") { store.openThread(thread.id) }
        Button("Branch with history", systemImage: "arrow.triangle.branch") {
            Task { await store.createSubThread(from: thread.id, title: "\(thread.title) branch", copyHistory: true) }
        }
        if let run = store.activeRun(in: thread.id) {
            Button("Stop", systemImage: "stop.fill", role: .destructive) { store.stop(runID: run.id) }
        }
        Button("Archive", systemImage: "archivebox", role: .destructive) { Task { await store.archiveThread(thread.id) } }
    }
}
