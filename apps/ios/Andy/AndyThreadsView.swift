import Combine
import SwiftUI

/// One conversation as the list shows it, with everything looked up in advance.
struct AndyThreadRow: Identifiable, Equatable {
    let thread: AndyThread
    var run: AndyRun? = nil
    var fresh = false
    var desktop = false
    var parent: String? = nil
    var ago = ""
    var pinned = false
    /// Work that is still going is not closed with one tap.
    var closes = false
    /// What a job that goes on by itself is waiting for.
    var rests: String?

    var id: String { thread.id }
    /// What its mark shows: the run while there is one, then how the work ended.
    var standing: AndyRunStatus? {
        if let run { return run.status }
        if rests != nil { return .queued }
        switch thread.job {
        case "working": return .running
        case "waiting": return .waiting
        case "failed": return .failed
        default: return nil
        }
    }
}

/// The whole list, sorted and ready to draw.
struct AndyThreadShelf: Equatable {
    var main: AndyThreadRow?
    /// Threads of the main chat that are still going or need something. They sit under it.
    var linked: [AndyThreadRow] = []
    /// Threads of the main chat that are finished. They are one line until it is opened.
    var ended: [AndyThreadRow] = []
    var live: [AndyThreadRow] = []
    var earlier: [AndyThreadRow] = []
    /// Only the pages this server has.
    var tabs: [AndyThreadsTab] = [.chats]
    /// What waits for an answer and what is going on, for the main chat's tile.
    var needs = 0
    var working = 0
    var resting = 0
    var paged: Bool { tabs.count > 1 }

    @MainActor
    static func build(from store: AndyStore) -> AndyThreadShelf {
        var rests: [String: String] = [:]
        var shelf = AndyThreadShelf(tabs: [.chats] + (store.capabilities.board ? [.board] : []) + (store.capabilities.dashboard ? [.dashboard] : []))
        if store.capabilities.desk {
            let desk = store.deskNow
            shelf.needs = desk.needs.count
            shelf.working = desk.working.filter { $0.state == .working }.count
            shelf.resting = desk.working.count - shelf.working
            for job in desk.working where job.state == .resting { rests[job.threadID] = job.rests }
        }
        var active: [String: AndyRun] = [:]
        for run in store.runs where run.status.isActive && active[run.threadID] == nil { active[run.threadID] = run }
        let mainID = store.mainThread?.id
        for thread in store.threads where !thread.archived {
            let run = active[thread.id]
            var row = AndyThreadRow(thread: thread, run: run, fresh: store.isNew(thread))
            if thread.main {
                if shelf.main == nil { shelf.main = row }
            } else if let mainID, thread.parentThreadID == mainID, !store.pins.contains(thread.id) {
                row.ago = AndyFormat.stamp(thread.updatedAt)
                row.rests = run == nil ? rests[thread.id] : nil
                row.closes = run == nil && row.rests == nil && store.unfinished(in: thread.id) == nil
                // A problem or a question is not finished, however long ago it stopped.
                if row.closes, row.standing == nil { shelf.ended.append(row) } else { shelf.linked.append(row) }
            } else if run != nil {
                row.desktop = store.usesDesktop(thread.id)
                shelf.live.append(row)
            } else {
                row.parent = store.parentThread(of: thread).flatMap { $0.main ? nil : $0.title }
                row.ago = AndyFormat.stamp(thread.updatedAt)
                row.pinned = store.pins.contains(thread.id)
                shelf.earlier.append(row)
            }
        }
        shelf.linked.sort { ($0.run == nil ? 1 : 0, $1.thread.updatedAt) < ($1.run == nil ? 1 : 0, $0.thread.updatedAt) }
        shelf.ended.sort { $0.thread.updatedAt > $1.thread.updatedAt }
        shelf.live.sort { rank($0) < rank($1) }
        shelf.earlier.sort { $0.thread.updatedAt > $1.thread.updatedAt }
        // Pinned ones come first, in the order the pins keep.
        let rows = Dictionary(shelf.earlier.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        shelf.earlier = store.pins.sorted(shelf.earlier.map(\.thread)).compactMap { rows[$0.id] }
        return shelf
    }

    private static func rank(_ row: AndyThreadRow) -> Int { row.desktop ? 0 : row.run?.status == .waiting ? 1 : 2 }
}

/// Stands between the store and the panel. The store changes many times a
/// second while Andy writes; the panel redraws only when its own rows do, and
/// never halfway through a slide.
@MainActor
final class AndyShelfKeeper: ObservableObject {
    @Published private(set) var shelf: AndyThreadShelf
    @Published private(set) var board: AndyBoard?
    @Published private(set) var boardMissing = false
    @Published private(set) var widgets: [AndyWidget] = []
    @Published private(set) var widgetsLoaded = false
    @Published private(set) var refreshing: Set<String> = []
    private let store: AndyStore
    private let drawer: AndyDrawer
    private var stale = false
    private var built = Date.distantPast
    private var waiting: Task<Void, Never>?
    private var watchers: Set<AnyCancellable> = []

    init(store: AndyStore, drawer: AndyDrawer) {
        self.store = store
        self.drawer = drawer
        shelf = AndyThreadShelf.build(from: store)
        store.objectWillChange
            .throttle(for: .milliseconds(250), scheduler: DispatchQueue.main, latest: true)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.refresh() }
            .store(in: &watchers)
        drawer.$moving.dropFirst().receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                guard let self, self.stale else { return }
                self.refresh()
            }
            .store(in: &watchers)
        store.$widgets.removeDuplicates().sink { [weak self] in self?.widgets = $0 }.store(in: &watchers)
        store.$widgetsLoaded.removeDuplicates().sink { [weak self] in self?.widgetsLoaded = $0 }.store(in: &watchers)
        store.$refreshingWidgets.removeDuplicates().sink { [weak self] in self?.refreshing = $0 }.store(in: &watchers)
    }

    /// Also called once a minute, so "2 min ago" moves on when nothing else does.
    func refresh() {
        stale = drawer.moving
        guard !stale else { return }
        // Out of sight, every two seconds is often enough to be up to date the moment it slides in.
        if !drawer.showing, Date().timeIntervalSince(built) < 2 {
            guard waiting == nil else { return }
            waiting = Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                self?.waiting = nil
                self?.refresh()
            }
            return
        }
        built = Date()
        let next = AndyThreadShelf.build(from: store)
        if next != shelf { shelf = next }
        if store.board != board { board = store.board }
        if store.boardMissing != boardMissing { boardMissing = store.boardMissing }
    }
}

/// 0 on Chats, 1 on the next page, and everything between while sliding. Only
/// the marker watches it.
@MainActor
final class AndySlide: ObservableObject {
    @Published var value: CGFloat = 0
}

/// Every conversation. Live ones are cards that show what is happening and can
/// be answered in place; the rest is a quiet list.
struct AndyThreadsView: View {
    /// Held for its actions only. What is drawn comes from the keeper.
    let store: AndyStore
    @ObservedObject private var drawer: AndyDrawer
    @StateObject private var keeper: AndyShelfKeeper
    @StateObject private var slide = AndySlide()
    @State private var searching = false
    @State private var query = ""
    @StateObject private var search = AndySearch()
    @State private var page: AndyThreadsTab? = .chats
    @State private var top: CGFloat = 110
    @FocusState private var focused: Bool
    @Environment(\.scenePhase) private var scenePhase

    init(store: AndyStore, drawer: AndyDrawer) {
        self.store = store
        _drawer = ObservedObject(wrappedValue: drawer)
        _keeper = StateObject(wrappedValue: AndyShelfKeeper(store: store, drawer: drawer))
    }

    private var paged: Bool { keeper.shelf.paged }
    private var tab: AndyThreadsTab { paged ? page ?? .chats : .chats }

    var body: some View {
        GeometryReader { area in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    chats.frame(width: area.size.width).id(AndyThreadsTab.chats)
                    if keeper.shelf.tabs.contains(.board) { workboard.frame(width: area.size.width).id(AndyThreadsTab.board) }
                    if keeper.shelf.tabs.contains(.dashboard) { dashboard.frame(width: area.size.width).id(AndyThreadsTab.dashboard) }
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
            .scrollDisabled(!paged)
            .modifier(AndyPageWatch(slide: $slide.value))
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .overlay(alignment: .top) { header.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { top = $0 } }
        .background { AndyVeil(energy: keeper.shelf.live.isEmpty ? 0 : 0.25) }
        .foregroundStyle(AndyTheme.text)
        .environment(\.andyResting, !drawer.showing)
        .onChange(of: query) { _, text in search.look(for: text, in: store) }
        .onAppear { page = paged ? store.threadsTab : .chats }
        .onChange(of: page) { _, now in
            guard let now else { return }
            settle(on: now)
            if now != .chats, searching { searching = false; query = "" }
        }
        .onChange(of: drawer.open) { _, open in
            if open {
                // Something in a conversation can ask for the dashboard before opening this.
                if paged, page != store.threadsTab { page = store.threadsTab }
            } else {
                focused = false
                if store.threadsTab != tab { store.threadsTab = tab }
            }
        }
        .onChange(of: drawer.moving) { _, moving in
            if !moving, !drawer.open, searching { searching = false; query = "" }
        }
        .task(id: "\(scenePhase)-\(drawer.open)") {
            guard drawer.open, scenePhase == .active else { return }
            while !Task.isCancelled {
                keeper.refresh()
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .task(id: "\(tab)-\(scenePhase)-\(drawer.open)") {
            guard tab != .chats, drawer.open, scenePhase == .active else { return }
            while tab == .board, !Task.isCancelled {
                await store.loadBoard()
                try? await Task.sleep(for: .seconds(8))
            }
            guard !Task.isCancelled else { return }
            var wait: TimeInterval = 15
            repeat {
                let before = store.widgets
                await store.loadWidgets()
                // Numbers that are not moving are asked for less often.
                wait = store.widgets == before ? min(60, wait * 2) : 15
                try? await Task.sleep(for: .seconds(wait))
            } while !Task.isCancelled
        }
    }

    /// The marker always ends up on the page that is showing, even if the system stops reporting the slide.
    private func settle(on tab: AndyThreadsTab) {
        Task {
            try? await Task.sleep(for: .milliseconds(120))
            let goal = CGFloat(keeper.shelf.tabs.firstIndex(of: tab) ?? 0)
            guard page == tab, abs(slide.value - goal) > 0.98 else { return }
            withAnimation(AndyMotion.settle) { slide.value = goal }
        }
    }

    private var chats: some View {
        ScrollView {
            AndyChatsPage(
                shelf: keeper.shelf, query: query, found: search.page, looking: search.state == .looking,
                watched: drawer.open && tab == .chats, search: search, store: store
            )
            .equatable()
            .modifier(AndyPageFrame(top: top))
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.refreshAll() }
        .environment(\.andyResting, !drawer.showing || tab != .chats)
    }

    private var workboard: some View {
        ScrollView {
            AndyBoardPage(board: keeper.board, missing: keeper.boardMissing, store: store).equatable().modifier(AndyPageFrame(top: top))
        }
        .refreshable { await store.loadBoard() }
        .environment(\.andyResting, !drawer.showing || tab != .board)
    }

    private var dashboard: some View {
        ScrollView {
            AndyDashboard(visible: tab == .dashboard && drawer.showing, widgets: keeper.widgets, loaded: keeper.widgetsLoaded, refreshing: keeper.refreshing, store: store)
                .equatable()
                .modifier(AndyPageFrame(top: top))
        }
        .refreshable { await store.loadWidgets() }
        .environment(\.andyResting, !drawer.showing || tab != .dashboard)
        .accessibilityIdentifier("andy-dashboard")
    }

    private var header: some View {
        VStack(spacing: 10) {
            HStack(spacing: 9) {
                AndyRoundButton(symbol: "chevron.left", label: "Back", identifier: "andy-threads-close") { store.panel = nil }
                Text("Threads").font(.system(size: 28, weight: .regular)).tracking(-0.8).padding(.leading, 4)
                Spacer()
                if tab == .chats {
                    AndyRoundButton(symbol: searching ? "xmark" : "magnifyingglass", label: searching ? "Close search" : "Search", identifier: "andy-threads-search") {
                        withAnimation(AndyMotion.settle) { searching.toggle() }
                        query = ""
                        focused = searching
                    }
                    .transition(.andyPop)
                }
                // The Workboard has its own button beside the shared threads.
                if tab != .board {
                    AndyRoundButton(symbol: "plus", label: tab == .chats ? "New conversation" : "New widget", identifier: "andy-threads-new", bright: true) {
                        if tab == .chats { store.createThread() } else { store.startChat("Make me a widget that shows ") }
                    }
                    .transition(.andyPop)
                }
            }
            .animation(AndyMotion.settle, value: tab)
            if paged {
                AndyPageTabs(slide: slide, tabs: keeper.shelf.tabs, tab: tab) { next in
                    AndyHaptics.light()
                    withAnimation(AndyMotion.settle) { page = next }
                }
            }
            if searching {
                TextField(store.canSearch ? "Search every conversation" : "Search titles and replies", text: $query)
                    .focused($focused)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 17)
                    .frame(height: 46)
                    .andyGlass(radius: 23)
                    .transition(.andyDrop)
                    .accessibilityIdentifier("andy-threads-query")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 2)
        .padding(.bottom, 8)
        .background { AndyHeaderFade() }
    }
}

/// The marker rides with the finger and stretches as it goes.
private struct AndyPageTabs: View {
    @ObservedObject var slide: AndySlide
    let tabs: [AndyThreadsTab]
    let tab: AndyThreadsTab
    let pick: (AndyThreadsTab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(tabs.enumerated()), id: \.element) { index, item in
                let near = 1 - min(1, abs(slide.value - CGFloat(index)))
                Button { pick(item) } label: {
                    Text(item.title)
                        .font(.subheadline.weight(.medium))
                        .opacity(0.6 + 0.4 * near)
                        .frame(maxWidth: .infinity, minHeight: 42)
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityAddTraits(tab == item ? .isSelected : [])
                .accessibilityIdentifier("andy-tab-\(item.rawValue)")
                .accessibilityValue(near > 0.9 ? "Marked" : "")
            }
        }
        .background {
            GeometryReader { area in
                let share = area.size.width / CGFloat(max(1, tabs.count)), last = CGFloat(tabs.count - 1)
                let at = min(last + 0.04, max(-0.04, slide.value))
                let stretch = abs(sin(.pi * min(last, max(0, slide.value)))) * 22
                Capsule().fill(AndyTheme.raised)
                    .overlay(Capsule().strokeBorder(AndyEdge.light, lineWidth: 0.7))
                    .frame(width: share - 8 + stretch, height: area.size.height - 8)
                    .offset(x: 4 + at * share - stretch / 2, y: 4)
            }
        }
        .andyGlass(radius: 21)
    }
}

/// Redraws only when a row, the search or its place on screen changes.
private struct AndyChatsPage: View, Equatable {
    let shelf: AndyThreadShelf
    let query: String
    /// What the server found inside messages so far.
    let found: AndySearchPage
    let looking: Bool
    /// The panel is out and on this page, so the desktop card may show the real screen.
    let watched: Bool
    let search: AndySearch
    let store: AndyStore
    @AppStorage("andy-jobs-folded") private var folded = false
    @State private var showsEnded = false

    private var under: Int { shelf.linked.count + shelf.ended.count }

    static func == (left: AndyChatsPage, right: AndyChatsPage) -> Bool {
        left.shelf == right.shelf && left.query == right.query && left.watched == right.watched
            && left.found == right.found && left.looking == right.looking
    }

    private func matching(_ rows: [AndyThreadRow]) -> [AndyThreadRow] {
        guard !query.isEmpty else { return rows }
        let kept = Set(AndySearchMerge.local(rows.map(\.thread), query: query, hits: found.hits).map(\.id))
        return rows.filter { kept.contains($0.id) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if query.isEmpty, let main = shelf.main {
                VStack(spacing: 0) {
                    mainRow(main)
                    if !folded {
                        ForEach(shelf.linked) { linkedRow($0).transition(.opacity) }
                        if !shelf.ended.isEmpty {
                            endedLine
                            if showsEnded { ForEach(shelf.ended) { linkedRow($0).transition(.opacity) } }
                        }
                    }
                }
            }
            cards(matching(shelf.live))
            list(matching(query.isEmpty ? shelf.earlier : shelf.linked + shelf.ended + shelf.earlier))
            if !query.isEmpty { AndySearchResults(search: search, known: (shelf.live + shelf.linked + shelf.ended + shelf.earlier).map(\.thread)) }
            HStack(spacing: 9) {
                Button { store.panel = .activity } label: { Label("All work", systemImage: "clock.arrow.circlepath") }
                    .accessibilityIdentifier("andy-open-activity")
                Button { store.panel = .settings } label: { Label("Settings", systemImage: "gearshape") }
                    .accessibilityIdentifier("andy-open-settings")
            }
            .buttonStyle(AndyPill(solid: false, wide: true))
        }
    }

    private func open(_ row: AndyThreadRow) {
        AndyHaptics.light()
        store.openThread(row.id)
    }

    private func fold() {
        AndyHaptics.light()
        withAnimation(AndyMotion.settle) { folded.toggle() }
    }

    /// The finished ones in one line. They put themselves away later.
    private var endedLine: some View {
        HStack(spacing: 0) {
            endedFold
            Button("Archive all") {
                AndyHaptics.light()
                let ids = shelf.ended.map(\.id)
                Task { [store] in await store.archiveJobs(ids) }
            }
            .font(.footnote.weight(.medium)).foregroundStyle(AndyTheme.accent)
            .frame(minHeight: 44).contentShape(Rectangle())
            .buttonStyle(AndyPress())
            .accessibilityIdentifier("andy-archive-finished")
        }
        .padding(.leading, 18)
        .overlay(alignment: .leading) { Rectangle().fill(AndyTheme.hairline).frame(width: 1.4) }
        .padding(.leading, 32)
        .padding(.trailing, 14)
    }

    private var endedFold: some View {
        Button {
            AndyHaptics.light()
            withAnimation(AndyMotion.settle) { showsEnded.toggle() }
        } label: {
            HStack(spacing: 11) {
                AndyStateRing(status: nil, size: 16)
                Text("\(shelf.ended.count) finished").font(.footnote.weight(.medium))
                Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold)).rotationEffect(.degrees(showsEnded ? 180 : 0))
                Spacer(minLength: 8)
                if shelf.ended.contains(where: \.fresh) { AndyNewDot() }
            }
            .foregroundStyle(AndyTheme.muted)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityValue(showsEnded ? "Shown" : "Hidden")
        .accessibilityIdentifier("andy-finished")
    }

    private func mainRow(_ row: AndyThreadRow) -> some View {
        mainTile(row)
            .overlay(alignment: .trailing) {
                if under > 0 {
                    Button { fold() } label: {
                        Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(AndyTheme.muted)
                            .rotationEffect(.degrees(folded ? -90 : 0))
                            .frame(width: 52, height: 64).contentShape(Rectangle())
                    }
                    .buttonStyle(AndyPress())
                    .accessibilityLabel(folded ? "Show the jobs" : "Hide the jobs")
                    .accessibilityIdentifier("andy-jobs-fold")
                }
            }
    }

    private func mainTile(_ row: AndyThreadRow) -> some View {
        Button { open(row) } label: {
            HStack(spacing: 13) {
                AndyOrb(
                    size: 46, energy: row.run != nil && row.run?.status != .waiting ? 0.45 : shelf.working > 0 ? 0.25 : 0.05,
                    warm: row.run?.status == .waiting || shelf.needs > 0 ? 0.5 : 0, storm: row.run?.storm ?? 0
                )
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.thread.title).font(.title3.weight(.semibold))
                    standing(row).font(.footnote).lineLimit(1)
                }
                Spacer(minLength: 8)
                if row.fresh { AndyNewDot() }
            }
            .padding(.leading, 14)
            .padding(.trailing, under > 0 ? 52 : 14)
            .frame(minHeight: 82)
            .contentShape(Rectangle())
            .andyCard(radius: 26)
        }
        .buttonStyle(AndyPress(depth: 0.98, opens: true))
        .accessibilityIdentifier("andy-main-chat")
    }

    /// What needs an answer and how much is going on, or else what he is doing right now.
    private func standing(_ row: AndyThreadRow) -> Text {
        let needs = shelf.needs == 0 ? nil : Text("\(shelf.needs) \(shelf.needs == 1 ? "needs" : "need") you").foregroundStyle(AndyTheme.warning).fontWeight(.semibold)
        let going = [shelf.working == 0 ? nil : "\(shelf.working) working", shelf.resting == 0 ? nil : "\(shelf.resting) waiting on results"].compactMap { $0 }
        let working = going.isEmpty ? nil : Text(going.joined(separator: ", ")).foregroundStyle(AndyTheme.muted)
        if let needs, let working { return needs + Text(", ").foregroundStyle(AndyTheme.muted) + working }
        if let one = needs ?? working { return one }
        return Text(row.run?.doing ?? (row.thread.preview.isEmpty ? "Ask anything. Long jobs get their own thread." : row.thread.preview)).foregroundStyle(AndyTheme.muted)
    }

    /// One thread of the main chat, joined to it by a thin line.
    private func linkedRow(_ row: AndyThreadRow) -> some View {
        HStack(spacing: 0) {
            Button { open(row) } label: {
                HStack(spacing: 11) {
                    AndyStateRing(status: row.standing, size: 16)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.thread.title.isEmpty ? "New conversation" : row.thread.title).font(.callout.weight(.medium)).lineLimit(1)
                        Text(row.run?.doing ?? row.rests ?? row.thread.preview).font(.footnote).foregroundStyle(row.standing == .waiting ? AndyTheme.warning : AndyTheme.muted).lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    if row.fresh { AndyNewDot() }
                    if let run = row.run, run.status != .waiting {
                        AndyElapsed(since: run.startedAt).font(.caption).foregroundStyle(AndyTheme.muted)
                    } else {
                        Text(row.ago).font(.caption).foregroundStyle(AndyTheme.muted)
                    }
                }
                .padding(.vertical, 9)
                .frame(minHeight: 50)
                .contentShape(Rectangle())
            }
            .buttonStyle(AndyPress(depth: 0.98, opens: true))
            .contextMenu { menu(row) }
            .accessibilityIdentifier("andy-thread-\(row.id)")
            if row.closes {
                Button {
                    AndyHaptics.light()
                    Task { await store.archiveThread(row.id) }
                } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(AndyTheme.muted)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel("Close \(row.thread.title)")
                .accessibilityIdentifier("andy-close-\(row.id)")
            }
        }
        .padding(.leading, 18)
        .overlay(alignment: .leading) { Rectangle().fill(AndyTheme.hairline).frame(width: 1.4) }
        .padding(.leading, 32)
        .padding(.trailing, row.closes ? 0 : 14)
    }

    @ViewBuilder private func cards(_ shown: [AndyThreadRow]) -> some View {
        if !shown.isEmpty {
            // There is one desktop, so one card shows it.
            let wide = shown.first { $0.desktop }
            let small = shown.filter { $0.id != wide?.id }
            VStack(spacing: 10) {
                if let wide { card(wide, desktop: true) }
                LazyVGrid(columns: small.count == 1 ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                    ForEach(small) { card($0, desktop: false) }
                }
            }
        }
    }

    private func card(_ row: AndyThreadRow, desktop: Bool) -> some View {
        Button { open(row) } label: { face(row, desktop: desktop) }
            .buttonStyle(AndyPress(depth: 0.98, opens: true))
            .contextMenu { menu(row) }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("andy-thread-\(row.id)")
    }

    private func face(_ row: AndyThreadRow, desktop: Bool) -> some View {
        let run = row.run
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 9) {
                AndyStateRing(status: run?.status, size: 17)
                Text(row.thread.title).font(.callout.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 0)
                if let run, run.status != .waiting { AndyElapsed(since: run.startedAt).font(.caption).foregroundStyle(AndyTheme.muted) }
            }
            if desktop {
                // The real screen has one place at a time, so out of sight this must not hold it.
                Group {
                    if watched { AndyDesktopScreen(place: .card) } else { Color.black.aspectRatio(AndyDesktopScreen.ratio, contentMode: .fit) }
                }
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .allowsHitTesting(false)
            }
            Text(detail(row)).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(3).multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let goal = row.thread.goal, goal.status == .active, run?.status != .waiting {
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
    }

    private func detail(_ row: AndyThreadRow) -> String {
        if let approval = row.run?.approval, approval.status == .pending { return approval.smart.headline }
        if let step = row.run?.progress.last(where: { $0.state == .running }) { return step.label }
        return row.thread.goal?.objective ?? row.thread.preview
    }

    @ViewBuilder private func list(_ rows: [AndyThreadRow]) -> some View {
        if rows.isEmpty {
            if !query.isEmpty, found.hits.isEmpty, !looking { Text("Nothing matches \"\(query)\".").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.horizontal, 6) }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if !shelf.live.isEmpty { Text("Earlier").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.bottom, 6) }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in
                        Button { open(row) } label: { AndyThreadLine(row: row).equatable() }
                            .buttonStyle(AndyPress(depth: 0.98, opens: true))
                            .contextMenu { menu(row) }
                            .accessibilityIdentifier("andy-thread-\(row.id)")
                    }
                }
            }
            .padding(.horizontal, 6)
        }
    }

    @ViewBuilder private func menu(_ row: AndyThreadRow) -> some View {
        Button("Open", systemImage: "bubble.left") { store.openThread(row.id) }
        AndyThreadChoices(thread: row.thread, store: store)
        Button("Branch with history", systemImage: "arrow.triangle.branch") {
            Task { await store.createSubThread(from: row.id, title: "\(row.thread.title) branch", copyHistory: true) }
        }
        if let run = row.run {
            Button("Stop", systemImage: "stop.fill", role: .destructive) { store.stop(runID: run.id) }
        }
        Button("Archive", systemImage: "archivebox", role: .destructive) { Task { await store.archiveThread(row.id) } }
    }
}

private struct AndyThreadLine: View, Equatable {
    let row: AndyThreadRow

    static func == (left: AndyThreadLine, right: AndyThreadLine) -> Bool { left.row == right.row }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    if row.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(AndyTheme.muted).accessibilityLabel("Pinned") }
                    Text(row.thread.title.isEmpty ? "New conversation" : row.thread.title).font(.callout.weight(.medium)).lineLimit(1)
                }
                Text(row.thread.preview).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                if let parent = row.parent {
                    Label(parent, systemImage: "arrow.triangle.branch").font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if row.fresh { AndyNewDot() }
            Text(row.ago).font(.caption).foregroundStyle(AndyTheme.muted)
        }
        .padding(.vertical, 11)
        .overlay(alignment: .top) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
        .contentShape(Rectangle())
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
