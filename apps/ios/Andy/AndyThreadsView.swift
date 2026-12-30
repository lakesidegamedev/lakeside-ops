import SwiftUI

/// Every conversation. Live ones are cards that show what is happening and can
/// be answered in place; the rest is a quiet list.
struct AndyThreadsView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var searching = false
    @State private var query = ""
    @StateObject private var search = AndySearch()
    @State private var page: AndyThreadsTab? = .chats
    /// 0 on Chats, 1 on the dashboard, and everything between while sliding.
    @State private var slide: CGFloat = 0
    @State private var top: CGFloat = 110
    @FocusState private var focused: Bool
    @Environment(\.scenePhase) private var scenePhase

    private var live: [AndyThread] {
        store.threads.filter { !$0.archived && !$0.main && store.activeRun(in: $0.id) != nil }.sorted { rank($0) < rank($1) }
    }

    private func rank(_ thread: AndyThread) -> Int {
        if store.usesDesktop(thread.id) { return 0 }
        return store.activeRun(in: thread.id)?.status == .waiting ? 1 : 2
    }

    private var earlier: [AndyThread] {
        let rest = store.threads.filter { !$0.archived && !$0.main && store.activeRun(in: $0.id) == nil }.sorted { $0.updatedAt > $1.updatedAt }
        return matching(store.pins.sorted(rest))
    }

    private func matching(_ list: [AndyThread]) -> [AndyThread] {
        AndySearchMerge.local(list, query: query, hits: search.page.hits)
    }

    var body: some View {
        GeometryReader { area in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    chats.frame(width: area.size.width).id(AndyThreadsTab.chats)
                    dashboard.frame(width: area.size.width).id(AndyThreadsTab.dashboard)
                }
                .scrollTargetLayout()
                .background {
                    GeometryReader { pages in
                        Color.clear.preference(key: AndyPageSlide.self, value: -pages.frame(in: .named("andy-pages")).minX / max(1, area.size.width))
                    }
                }
            }
            .coordinateSpace(name: "andy-pages")
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $page)
            .scrollDisabled(!store.capabilities.dashboard)
            .modifier(AndyPageWatch(slide: $slide))
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .overlay(alignment: .top) { header.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { top = $0 } }
        .background { AndyVeil(energy: live.isEmpty ? 0 : 0.25) }
        .foregroundStyle(AndyTheme.text)
        .onChange(of: query) { _, text in search.look(for: text, in: store) }
        .onAppear { page = store.capabilities.dashboard ? store.threadsTab : .chats }
        .onChange(of: page) { _, now in
            guard let now else { return }
            settle(on: now)
            guard now != store.threadsTab else { return }
            store.threadsTab = now
            if now == .dashboard, searching { searching = false; query = "" }
        }
        .task(id: "\(store.threadsTab)-\(scenePhase)") {
            guard store.threadsTab == .dashboard, scenePhase == .active else { return }
            repeat {
                await store.loadWidgets()
                try? await Task.sleep(for: .seconds(15))
            } while !Task.isCancelled
        }
    }

    /// The marker always ends up on the page that is showing, even if the system stops reporting the slide.
    private func settle(on tab: AndyThreadsTab) {
        Task {
            try? await Task.sleep(for: .milliseconds(120))
            let goal: CGFloat = tab == .chats ? 0 : 1
            guard page == tab, abs(slide - goal) > 0.98 else { return }
            withAnimation(.spring(duration: 0.4, bounce: 0.16)) { slide = goal }
        }
    }

    private var chats: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if query.isEmpty, let main = store.mainThread { mainRow(main) }
                cards
                list
                if !query.isEmpty { AndySearchResults(search: search, known: store.threads.filter { !$0.main }) }
                HStack(spacing: 9) {
                    Button { store.panel = .activity } label: { Label("All work", systemImage: "clock.arrow.circlepath") }
                        .accessibilityIdentifier("andy-open-activity")
                    Button { store.panel = .settings } label: { Label("Settings", systemImage: "gearshape") }
                        .accessibilityIdentifier("andy-open-settings")
                }
                .buttonStyle(AndyPill(solid: false, wide: true))
            }
            .modifier(AndyPageFrame(top: top))
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.refreshAll() }
    }

    private var dashboard: some View {
        ScrollView {
            AndyDashboard(visible: store.threadsTab == .dashboard).modifier(AndyPageFrame(top: top))
        }
        .refreshable { await store.loadWidgets() }
        .accessibilityIdentifier("andy-dashboard")
    }

    private var header: some View {
        VStack(spacing: 10) {
            HStack(spacing: 9) {
                AndyRoundButton(symbol: "chevron.left", label: "Back", identifier: "andy-threads-close") { store.panel = nil }
                Text("Threads").font(.system(size: 28, weight: .regular)).tracking(-0.8).padding(.leading, 4)
                Spacer()
                if store.threadsTab == .chats {
                    AndyRoundButton(symbol: searching ? "xmark" : "magnifyingglass", label: searching ? "Close search" : "Search", identifier: "andy-threads-search") {
                        withAnimation(.snappy) { searching.toggle() }
                        query = ""
                        focused = searching
                    }
                    .transition(.scale(scale: 0.4).combined(with: .opacity))
                }
                AndyRoundButton(symbol: "plus", label: store.threadsTab == .chats ? "New conversation" : "New widget", identifier: "andy-threads-new", bright: true) {
                    if store.threadsTab == .chats { store.createThread() } else { store.startChat("Make me a widget that shows ") }
                }
            }
            .animation(.spring(duration: 0.35, bounce: 0.25), value: store.threadsTab)
            if store.capabilities.dashboard { tabs }
            if searching {
                TextField(store.canSearch ? "Search every conversation" : "Search titles and replies", text: $query)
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

    /// The marker rides with the finger and stretches as it goes.
    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(AndyThreadsTab.allCases, id: \.self) { tab in
                let near = 1 - min(1, abs(slide - (tab == .chats ? 0 : 1)))
                Button {
                    AndyHaptics.light()
                    withAnimation(.spring(duration: 0.48, bounce: 0.16)) { page = tab }
                } label: {
                    Text(tab.title)
                        .font(.subheadline.weight(.medium))
                        .opacity(0.6 + 0.4 * near)
                        .frame(maxWidth: .infinity, minHeight: 42)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(store.threadsTab == tab ? .isSelected : [])
                .accessibilityIdentifier("andy-tab-\(tab.rawValue)")
                .accessibilityValue(near > 0.9 ? "Marked" : "")
            }
        }
        .background {
            GeometryReader { area in
                let half = area.size.width / 2
                let at = min(1.04, max(-0.04, slide))
                let stretch = sin(.pi * min(1, max(0, slide))) * 26
                Capsule().fill(AndyTheme.raised)
                    .overlay(Capsule().strokeBorder(AndyEdge.light, lineWidth: 0.7))
                    .frame(width: half - 8 + stretch, height: area.size.height - 8)
                    .offset(x: 4 + at * half - stretch / 2, y: 4)
            }
        }
        .andyGlass(radius: 21)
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

    private func mainRow(_ thread: AndyThread) -> some View {
        let run = store.activeRun(in: thread.id)
        return Button {
            AndyHaptics.light()
            store.openThread(thread.id)
        } label: {
            HStack(spacing: 13) {
                AndyOrb(size: 38, energy: run == nil ? 0.05 : 0.45, warm: run?.status == .waiting ? 0.5 : 0)
                VStack(alignment: .leading, spacing: 3) {
                    Text(thread.title).font(.headline)
                    Text(run?.doing ?? (thread.preview.isEmpty ? "Ask anything. Long jobs get their own thread." : thread.preview))
                        .font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
                Spacer(minLength: 8)
                if store.isNew(thread) { AndyNewDot() }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 70)
            .contentShape(Rectangle())
            .andyCard(radius: 26)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("andy-main-chat")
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
            if !query.isEmpty, search.page.hits.isEmpty, search.state != .looking { Text("Nothing matches \"\(query)\".").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.horizontal, 6) }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if !live.isEmpty { Text("Earlier").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.bottom, 6) }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, thread in
                        Button {
                            AndyHaptics.light()
                            store.openThread(thread.id)
                        } label: { line(thread) }
                        .buttonStyle(.plain)
                        .modifier(AndyArrive(index: index))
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
                HStack(spacing: 6) {
                    if store.pins.contains(thread.id) { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(AndyTheme.muted).accessibilityLabel("Pinned") }
                    Text(thread.title.isEmpty ? "New conversation" : thread.title).font(.callout.weight(.medium)).lineLimit(1)
                }
                Text(thread.preview).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                if let parent = store.parentThread(of: thread), !parent.main {
                    Label(parent.title, systemImage: "arrow.triangle.branch").font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if store.isNew(thread) { AndyNewDot() }
            Text(AndyFormat.relative(thread.updatedAt)).font(.caption).foregroundStyle(AndyTheme.muted)
        }
        .padding(.vertical, 11)
        .overlay(alignment: .top) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
        .contentShape(Rectangle())
    }

    @ViewBuilder private func menu(_ thread: AndyThread) -> some View {
        Button("Open", systemImage: "bubble.left") { store.openThread(thread.id) }
        AndyThreadChoices(thread: thread, store: store)
        Button("Branch with history", systemImage: "arrow.triangle.branch") {
            Task { await store.createSubThread(from: thread.id, title: "\(thread.title) branch", copyHistory: true) }
        }
        if let run = store.activeRun(in: thread.id) {
            Button("Stop", systemImage: "stop.fill", role: .destructive) { store.stop(runID: run.id) }
        }
        Button("Archive", systemImage: "archivebox", role: .destructive) { Task { await store.archiveThread(thread.id) } }
    }
}

struct AndyNewDot: View {
    var body: some View {
        Circle().fill(AndyTheme.accent).frame(width: 8, height: 8).shadow(color: AndyTheme.accent.opacity(0.6), radius: 4).accessibilityLabel("New")
    }
}

/// Follows the pages as they slide. From iOS 18 only the scroll view itself reports this reliably.
private struct AndyPageWatch: ViewModifier {
    @Binding var slide: CGFloat

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.x / max(1, $0.containerSize.width) } action: { _, now in slide = now }
        } else {
            content.onPreferenceChange(AndyPageSlide.self) { slide = $0 }
        }
    }
}

private struct AndyPageSlide: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private struct AndyPageFrame: ViewModifier {
    let top: CGFloat

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 16)
            .padding(.top, top + 6)
            .padding(.bottom, 50)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
    }
}
