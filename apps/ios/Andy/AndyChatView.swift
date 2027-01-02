import SwiftUI
import UIKit

struct AndyChatView: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var desktop: AndyDesktop
    let thread: AndyThread
    /// Following the newest words. Only the owner's own scrolling turns it off.
    @State private var pinned = true
    @State private var scroll = AndyScrollMemory()
    /// The first message drawn. Everything before it waits behind a button.
    @State private var oldest: String?
    @StateObject private var followUps = AndyFollowUpState()
    @State private var showNewThread = false
    @State private var showGoal = false
    @State private var showModels = false
    @State private var deskOpen = false
    @Environment(\.andyDrawer) private var drawer

    private var run: AndyRun? { store.activeRun(in: thread.id) }

    var body: some View {
        // Worked out once for each redraw. A reply being written redraws this many times a second.
        let messages = AndyTranscript.shown(store.messages[thread.id] ?? []) { store.isAway($0) }
        let run = self.run
        let next = suggested(messages, run)
        // Placed once for the whole list, not again for every message.
        let watches = shelves(messages)
        let start = AndyWindow.start(messages.map(\.id), oldest: oldest, wanted: store.places[thread.id]?.message)
        let drawn = messages.dropFirst(start).map(\.id)
        // Jobs report in the main chat, so a question there can have their lines under it and still be open.
        let asking = run == nil ? (thread.main ? AndyThreadReport.open(in: messages) : messages.last?.id) : nil
        ScrollViewReader { proxy in
            ScrollView {
                // Not a lazy stack. One of those guesses the height of what it has not drawn, and correcting the guess while
                // the chat holds on to its end could go on for ever and freeze the app. Few enough are drawn to measure them all.
                VStack(alignment: .leading, spacing: 20) {
                    family
                    if start > 0 {
                        Button("Earlier messages") { showEarlier(messages.map(\.id), from: start, proxy: proxy) }
                            .buttonStyle(AndyPill(solid: false))
                            .frame(maxWidth: .infinity)
                            .accessibilityIdentifier("andy-earlier")
                    }
                    // His steps sit between what was asked and what he is writing, and stay put until he is done.
                    let rows = Array(messages.enumerated()).dropFirst(start)
                    // A follow-up he starts by himself has no question, so it comes after everything said before it.
                    let asked = messages.lastIndex { $0.role == .owner || (run != nil && $0.runID != run?.id && $0.status != .streaming) } ?? -1
                    let before = Array(rows.prefix(while: { $0.offset <= asked }))
                    let after = Array(rows.dropFirst(before.count))
                    ForEach(before, id: \.element.id) { row($0.offset, $0.element, in: messages, idle: run == nil, asking: asking, watches: watches) }
                    if let run, !AndyStepRow.rows(run.progress).isEmpty {
                        AndyLiveSteps(steps: run.progress, hidden: store.hidesSteps(of: run), hide: run.status == .waiting ? nil : { [store] in store.hideSteps(of: run) })
                            .id(run.id).transition(.opacity)
                    }
                    ForEach(after, id: \.element.id) { row($0.offset, $0.element, in: messages, idle: run == nil, asking: asking, watches: watches) }
                    AndyWatches(thread: thread, shelf: watches[""], quiet: run != nil)
                    if store.showsDesktop(in: thread.id) { AndyDesktopInline(threadID: thread.id).padding(.horizontal, -8) }
                    if let run {
                        if run.status != .waiting {
                            AndyWorking(
                                run: run,
                                writing: messages.last.map { $0.role == .andy && $0.status == .streaming } ?? false,
                                deciding: store.isDeciding(run),
                                model: store.model(for: run),
                                candidates: store.effortLevels.map(\.model),
                                seen: pinned
                            ).transition(.opacity)
                        }
                        if let approval = run.approval, approval.status == .pending {
                            AndyApprovalCard(approval: approval).padding(.horizontal, -6)
                        }
                    }
                    if let reason = failure(messages, run) { trouble(reason) }
                    Color.clear.frame(height: 4).id("end")
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY.rounded() } action: {
                            scroll.end = $0
                            settle(proxy: proxy)
                        }
                }
                .frame(maxWidth: 760, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .frame(maxWidth: .infinity, alignment: .center)
                .coordinateSpace(.named(AndyPlaces.space))
                .onGeometryChange(for: CGFloat.self) { $0.size.height.rounded() } action: { store.places.height = $0 }
            }
            .refreshable { await store.loadMessages(thread.id) }
            .modifier(AndyScrollWatch(
                touching: { now in
                    scroll.touching = now
                    if now { followUps.show() } else { settle(proxy: proxy) }
                    if !now { store.places.note(thread.id, messages: drawn, viewBottom: scroll.box, gap: scroll.gap, top: scroll.end - store.places.height) }
                }
            ))
            .modifier(AndyReturnToPlace(threadID: thread.id, messages: drawn, proxy: proxy, pinned: $pinned))
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .mask { AndyEdgeFade() }
            .environment(\.andySplits, hasDesk)
            .overlay {
                // A tap anywhere else puts the list away.
                if deskOpen { Color.black.opacity(0.22).ignoresSafeArea().onTapGesture { withAnimation(AndyMotion.settle) { deskOpen = false } }.transition(.opacity).accessibilityHidden(true) }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                header.onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY.rounded() } action: { store.places.viewTop = $0 }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    // Either the way back down or what could come next, never both. The room is only taken while something is in it.
                    // The arrow growing the bar pushes the end further away and its leaving brings the end closer, so neither undoes itself.
                    HStack(spacing: 0) {
                        ZStack {
                            if !pinned {
                                let liveStreaming = run != nil && messages.last?.status == .streaming
                                Button {
                                    toLatest(proxy)
                                } label: {
                                    Group {
                                        if liveStreaming {
                                            HStack(spacing: 6) {
                                                Circle().fill(AndyTheme.healthy).frame(width: 7, height: 7)
                                                Text("Live").font(.footnote.weight(.semibold))
                                                Image(systemName: "arrow.down").font(.system(size: 13, weight: .semibold))
                                            }
                                            .padding(.horizontal, 14)
                                            .frame(minHeight: 44)
                                            .andyGlass(radius: 22, interactive: true)
                                        } else {
                                            Image(systemName: "arrow.down")
                                                .font(.system(size: 15, weight: .medium))
                                                .frame(width: 44, height: 44)
                                                .andyGlass(radius: 22, interactive: true)
                                        }
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(AndyPress(depth: 0.93, glass: true))
                                .accessibilityLabel(liveStreaming ? "Jump to live reply" : "Latest")
                                .modifier(AndyAboveBox())
                                .transition(.andyPop)
                            }
                            AndyFollowUps(state: followUps, drafts: store.drafts, threadID: thread.id, atEnd: pinned) { [store] step in
                                Task { await store.send(step) }
                            }
                        }
                        .frame(maxWidth: .infinity)
                        AndyReadStop()
                    }
                    AndyComposer(drafts: store.drafts, threadID: thread.id)
                }
                .padding(.top, 6)
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity, alignment: .center)
                .animation(AndyMotion.quick, value: pinned)
                .frame(maxWidth: .infinity)
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY.rounded() } action: {
                    scroll.box = $0
                    settle(proxy: proxy)
                }
            }
            .onChange(of: tail(messages, run)) { _, _ in
                if #unavailable(iOS 18.0) { proxy.scrollTo("end", anchor: .bottom) }
            }
            // New words do not redraw this view, so before iOS 18 they are watched for on their own.
            .background {
                if let last = messages.last, last.status == .streaming {
                    AndyFollowWords(words: store.liveText(for: last)) {
                        if #unavailable(iOS 18.0) { proxy.scrollTo("end", anchor: .bottom) }
                    }
                }
            }
            // The history arrived, or older messages were added above it.
            .onChange(of: drawn.first, initial: true) { old, first in
                // Held by name, so a new message at the end never drops one from the top.
                oldest = first
                if old != first, pinned, !scroll.touching { jump(proxy) }
            }
            .onChange(of: messages.last?.id) { old, _ in
                guard old != nil, messages.last?.role == .owner else { return }
                pinned = true
                withAnimation(AndyMotion.settle) { proxy.scrollTo("end", anchor: .bottom) }
            }
        }
        .onChange(of: next, initial: true) { _, next in followUps.offer(next) }
        .onChange(of: deskOpen) { was, now in if was, !now { store.sawDesk() } }
        .sheet(isPresented: $showModels) { AndyModelPicker().environmentObject(store) }
        .sheet(isPresented: $showNewThread) { AndyNewThreadSheet(parent: thread) }
        .sheet(isPresented: $showGoal) {
            if let goal {
                AndyGoalBanner(goal: goal) { showGoal = false }
                    .padding(22)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .foregroundStyle(AndyTheme.text)
                    .presentationDetents([.medium])
                    .presentationDragIndicator(.visible)
            }
        }
    }

    private func shelves(_ messages: [AndyMessage]) -> [String: AndyWatch.Shelf] {
        guard !store.watches.isEmpty else { return [:] }
        // Work with a row on his desk is not listed a second time.
        let onDesk = hasDesk ? Set(store.desk.working.map(\.threadID)) : []
        let placed = AndyWatch.placed(store.watches.filter { !onDesk.contains($0.threadID) }, thread: thread.id, main: thread.main, messages: messages)
        let deciding = Set(store.watches.filter { store.approval(for: $0) != nil }.map(\.id))
        return AndyWatch.shelves(placed, deciding: deciding) { store.hides($0) }
    }

    private func row(_ index: Int, _ message: AndyMessage, in messages: [AndyMessage], idle: Bool, asking: String?, watches: [String: AndyWatch.Shelf]) -> some View {
        let finished = finishedRun(message)
        let latest = idle && message.id == messages.last?.id
        // The header names the model. An answer only does when it came from another one than the answer before it.
        let maker = changedMaker(index, message, run: finished, in: messages)
        return VStack(alignment: .leading, spacing: 20) {
            if AndyTimeMark.shows(message, after: index == 0 ? nil : messages[index - 1]) { AndyTimeMark(date: message.at) }
            AndyMessageRow(
                message: message,
                run: finished,
                latest: latest,
                open: latest || message.id == asking,
                answer: AndyThreadReport.reply(to: index, in: messages),
                maker: maker,
                store: store
            )
            .equatable()
            .modifier(AndyPlaceMark(id: message.id, places: store.places, found: store.lit == message.id))
            AndyWatches(thread: thread, shelf: watches[message.id], quiet: !idle)
        }
    }

    private func changedMaker(_ index: Int, _ message: AndyMessage, run: AndyRun?, in messages: [AndyMessage]) -> AndyMaker? {
        guard message.role == .andy, let model = run?.route?.model,
              let before = messages[..<index].last(where: { $0.role == .andy }).flatMap({ finishedRun($0) })?.route?.model,
              AndyFormat.modelName(before) != AndyFormat.modelName(model) else { return nil }
        return AndyMaker(model: model, provider: thread.provider, place: nil)
    }

    /// The newest reply, once he is done with it. Its follow-ups float above the message box.
    private func suggested(_ messages: [AndyMessage], _ run: AndyRun?) -> AndyMessage? {
        guard run == nil, let last = messages.last, last.role == .andy, last.status == .final else { return nil }
        return last
    }

    /// The view moved, grew or shrank. Stay with the newest words unless the
    /// owner is reading further up.
    private func settle(proxy: ScrollViewProxy) {
        // Scrolling changes the very sizes that call this. Once, and after the layout is done, it can never go round in circles inside it.
        guard !scroll.settling else { return }
        scroll.settling = true
        Task { @MainActor in
            scroll.settling = false
            stay(proxy)
        }
    }

    /// The owner asked for the end, so nothing left over from an earlier touch or jump may hold the chat back.
    private func toLatest(_ proxy: ScrollViewProxy) {
        store.places.set(thread.id, nil)
        store.places.returning = false
        scroll.touching = false
        pinned = true
        if scroll.gap < 1500 {
            withAnimation(AndyMotion.settle) { proxy.scrollTo("end", anchor: .bottom) }
        } else {
            jump(proxy)
        }
        Task { @MainActor in
            for wait in [400, 200] {
                try? await Task.sleep(for: .milliseconds(wait))
                // Already on the way somewhere else, by the owner's own hand.
                guard !scroll.touching else { return }
                pinned = true
                if scroll.gap > 3 { jump(proxy) }
            }
        }
    }

    /// Draws some more of the past and keeps the message that was on top where it is.
    private func showEarlier(_ ids: [String], from start: Int, proxy: ScrollViewProxy) {
        pinned = false
        store.places.returning = true
        oldest = ids[max(0, start - AndyWindow.size)]
        Task { @MainActor in
            var still = Transaction()
            still.disablesAnimations = true
            for _ in 0..<2 {
                withTransaction(still) { proxy.scrollTo(ids[start], anchor: .top) }
                try? await Task.sleep(for: .milliseconds(50))
            }
            store.places.returning = false
        }
    }

    private func stay(_ proxy: ScrollViewProxy) {
        // Before iOS 18 a finger on the screen cannot be told apart from new words arriving.
        guard #available(iOS 18.0, *), !store.places.returning else { return }
        // Everything is drawn a little smaller while the panel comes over it.
        let gap = scroll.gap / (drawer?.track.scale ?? 1)
        // At the end counts however he got there: a glide, a shorter reply or the keyboard closing.
        let near = AndyScrollMemory.near(gap: gap, touching: scroll.touching, pinned: pinned)
        if near || scroll.touching {
            if pinned != near { pinned = near }
        }
        if scroll.touching { return }
        if pinned, gap > 3 {
            if scroll.glides() {
                withAnimation(AndyMotion.follow) { proxy.scrollTo("end", anchor: .bottom) }
            } else {
                jump(proxy)
            }
        }
    }

    /// To the newest words at once, with nothing scrolling past.
    private func jump(_ proxy: ScrollViewProxy) {
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) { proxy.scrollTo("end", anchor: .bottom) }
    }

    /// A run that ended without a word still has to say why.
    private func failure(_ messages: [AndyMessage], _ run: AndyRun?) -> String? {
        guard run == nil, messages.last?.role == .owner, messages.last?.waiting == false,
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
    private func tail(_ messages: [AndyMessage], _ run: AndyRun?) -> Int {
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
                    if store.capabilities.models {
                        Button { showModels = true } label: {
                            Label("Model", systemImage: "cpu")
                            Text((speaker?.line ?? modelName) + (thread.fullAccess ? ", full access" : ""))
                        }
                        .accessibilityIdentifier("andy-menu-model")
                        Divider()
                    }
                    if let goal {
                        Button { showGoal = true } label: {
                            Label(goal.objective, systemImage: "target")
                            Text(goal.status == .paused ? "Goal, paused" : "Goal, \(goal.turnsUsed) of \(goal.maxTurns)")
                        }
                        .accessibilityIdentifier("andy-menu-goal")
                        Divider()
                    }
                    AndyThreadChoices(thread: thread, store: store)
                    if store.capabilities.fork {
                        Button("New linked thread", systemImage: "plus.bubble") { showNewThread = true }
                        Button("Branch with history", systemImage: "arrow.triangle.branch") {
                            Task { await store.createSubThread(from: thread.id, title: "\(thread.title) branch", copyHistory: true) }
                        }
                    }
                    if store.capabilities.desktop {
                        Button("Show desktop", systemImage: "display") { store.desktopThreads.insert(thread.id) }
                    }
                    Divider()
                    Button("Archive", systemImage: "archivebox", role: .destructive) { Task { await store.archiveThread(thread.id) } }
                } label: {
                    HStack(spacing: 6) {
                        // The ball in the conversation does the moving. This one takes over once that is scrolled away.
                        AndyOrb(size: 38, energy: run == nil ? 0 : run?.status == .waiting ? 0.35 : pinned ? 0.2 : 0.85, warm: run?.status == .waiting ? 1 : 0, storm: pinned ? 0 : run?.storm ?? 0, alive: run != nil && run?.status != .waiting && !pinned)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(thread.title.isEmpty ? "New conversation" : thread.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                            HStack(spacing: 4) {
                                if run != nil || busy == 0, let brand = speaker?.brand { AndyBrandMark(brand: brand, size: 11) }
                                AndyShimmerText(text: status, active: run != nil && run?.status != .waiting).font(.caption2).lineLimit(1)
                                    .accessibilityIdentifier("andy-connection-mode")
                            }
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
                AndyRoundButton(symbol: "square.and.pencil", label: "New side chat", identifier: "andy-new-chat") { store.createThread() }
            }
            .padding(.horizontal, 16)
            // One row and no more. What needs an answer is counted on the main chat in it, and the goal is in the menu above.
            if !hasDesk, store.mainThread == nil { waiting }
            AndyRail(current: thread.id)
            if hasDesk { AndyDeskLine(open: $deskOpen) }
        }
        .padding(.top, 2)
        .padding(.bottom, 6)
    }

    private var goal: AndyGoal? { thread.goal.flatMap { $0.status == .active || $0.status == .paused ? $0 : nil } }

    /// The main chat carries everything he works on along its top.
    private var hasDesk: Bool { thread.main && store.capabilities.desk }

    /// Who is on this conversation now, or answered it last.
    private var speaker: AndyMaker? {
        let latest = run ?? store.runs.first { $0.threadID == thread.id && $0.route?.model != nil }
        return AndyMaker(model: run?.route?.model ?? thread.model ?? latest?.route?.model, provider: thread.provider, place: latest?.route?.place)
    }

    private var busy: Int { hasDesk ? store.desk.working.filter { $0.state == .working }.count : 0 }
    private var modelName: String { speaker?.name ?? "Automatic" }

    private var status: String {
        guard let run else {
            return busy > 0 ? "\(busy) working" : modelName
        }
        switch run.status {
        case .waiting: return "Needs your answer"
        case .stopping: return "Stopping"
        default: return "Working"
        }
    }

    /// A decision from anywhere else, so it is never missed while reading here.
    @ViewBuilder private var waiting: some View {
        let others = store.needs.filter { $0.threadID != thread.id }
        if let first = others.first {
            Button {
                AndyHaptics.light()
                store.review(first)
            } label: {
                HStack(spacing: 11) {
                    AndyStateRing(status: .waiting)
                    Text(others.count > 1 ? "\(others.count) approvals waiting" : first.smart.headline).font(.footnote.weight(.medium)).lineLimit(1)
                    Spacer(minLength: 6)
                    Text("Review").font(.footnote.weight(.semibold)).foregroundStyle(AndyTheme.accent)
                }
                .padding(.horizontal, 15)
                .frame(minHeight: 42)
                .contentShape(Rectangle())
                .andyCard(radius: 21)
            }
            .buttonStyle(AndyPress())
            .padding(.horizontal, 14)
            .accessibilityIdentifier("andy-chat-approval")
        }
    }

    /// Where this conversation came from and what grew out of it.
    @ViewBuilder private var family: some View {
        // The main chat has a card for each of its threads, and is always one tap away above.
        let children = thread.main ? [] : store.childThreads(of: thread.id)
        let parent = store.parentThread(of: thread).flatMap { $0.main ? nil : $0 }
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
        .buttonStyle(AndyPress())
        .accessibilityIdentifier(identifier)
    }
}

/// Text fades out under the floating buttons instead of colliding with them.
struct AndyHeaderFade: View {
    var body: some View {
        LinearGradient(
            stops: [
                .init(color: AndyTheme.background, location: 0),
                .init(color: AndyTheme.background, location: 0.84),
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

/// The room for one thing just above the message box.
struct AndyAboveBox: ViewModifier {
    func body(content: Content) -> some View { content.frame(height: 48).padding(.bottom, 10) }
}

/// The conversation itself fades away under the header and the message box, so the light behind it carries on to the edges
/// of the screen instead of stopping at a painted strip.
struct AndyEdgeFade: View {
    var body: some View {
        GeometryReader { area in
            let top = area.safeAreaInsets.top, bottom = area.safeAreaInsets.bottom
            VStack(spacing: 0) {
                Color.clear.frame(height: max(0, top - 14))
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 28)
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 30)
                Color.clear.frame(height: max(0, bottom - 10))
            }
            .frame(width: area.size.width, height: area.size.height + top + bottom)
            .offset(y: -top)
        }
    }
}

/// What Andy is doing right now, with the finished steps above it.
struct AndyWorking: View {
    let run: AndyRun
    var writing = false
    var deciding = false
    var model: String?
    var candidates: [String] = []
    var seen = true

    private var label: String {
        let busy = run.progress.contains { $0.state == .running && !AndyStepWords.isFiller($0.label) }
        return writing && !busy && run.status != .stopping ? "Writing to you…" : run.doing
    }

    /// The ball is large while there is nothing to read yet, and steps back once the words come.
    private var thinking: Bool { !writing && run.status != .stopping }

    var body: some View {
        HStack(spacing: thinking ? 4 : 2) {
            AndyThinkingBall(size: thinking ? 96 : 42, storm: thinking ? run.storm : 0.2, energy: run.status == .stopping ? 0.1 : thinking ? 0.9 : 0.4, alive: seen)
                .padding(.leading, thinking ? -14 : -6)
                .padding(.vertical, thinking ? -10 : -4)
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    AndyShimmerText(text: label)
                        .font(.subheadline)
                        .lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .id(label)
                        .transition(.blurReplace)
                    AndyElapsed(since: run.startedAt).font(.footnote).foregroundStyle(AndyTheme.muted)
                }
                if thinking { AndyModelNow(model: model, deciding: deciding, candidates: candidates).transition(.opacity) }
            }
        }
        .animation(AndyMotion.settle, value: label)
        .animation(AndyMotion.settle, value: thinking)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-working")
    }
}

/// Andy's ball in the conversation. It is always drawn at one size and scaled, so growing and shrinking stays smooth.
struct AndyThinkingBall: View {
    let size: CGFloat
    let storm: Double
    let energy: Double
    /// Out of sight it stands still.
    var alive = true
    private static let drawn: CGFloat = 96

    var body: some View {
        AndyOrb(size: Self.drawn, energy: energy, storm: storm, alive: alive)
            .scaleEffect(size / Self.drawn)
            .frame(width: size, height: size)
    }
}

struct AndyStepList: View, Equatable {
    let steps: [AndyProgressStep]
    var collapsed = 3
    var live = false
    @State private var open: Set<String> = []

    static func == (left: AndyStepList, right: AndyStepList) -> Bool {
        left.steps == right.steps && left.collapsed == right.collapsed && left.live == right.live
    }

    var body: some View {
        let parts = AndyStepPart.parts(AndyStepRow.rows(steps))
        VStack(alignment: .leading, spacing: 14) {
            ForEach(parts) { part in
                VStack(alignment: .leading, spacing: 8) {
                    if let words = part.words {
                        AndyMarkdown(text: words.text, names: words.said ?? []).transition(.identity)
                    }
                    stepRows(part, shown: collapsed)
                }
            }
        }
        .animation(live ? AndyMotion.settle : nil, value: parts)
    }

    @ViewBuilder private func stepRows(_ part: AndyStepPart, shown: Int) -> some View {
        let hidden = open.contains(part.id) ? 0 : max(0, part.steps.count - shown)
        VStack(alignment: .leading, spacing: 7) {
            if hidden > 0 {
                Button { withAnimation(AndyMotion.quick) { _ = open.insert(part.id) } } label: {
                    Text("\(hidden) earlier \(hidden == 1 ? "step" : "steps")")
                        .font(.footnote).foregroundStyle(AndyTheme.muted).contentTransition(.numericText())
                        .padding(.leading, 27).frame(minHeight: 28).contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
            }
            ForEach(part.steps.dropFirst(hidden)) { row in
                AndyStepLine(row: row, live: live).transition(.andyRise)
            }
        }
    }
}

struct AndyMessageRow: View, Equatable {
    let message: AndyMessage
    let run: AndyRun?
    let latest: Bool
    /// Whether what it asks can still be answered.
    let open: Bool
    /// What the owner said next.
    let answer: String?
    /// Who wrote it, when that is known.
    var maker: AndyMaker? = nil
    /// Held for its actions only. Observing it would redraw every message.
    let store: AndyStore
    @State private var showSteps = false
    @State private var copied = false
    @Environment(\.andyVoiceReader) private var reader

    static func == (left: AndyMessageRow, right: AndyMessageRow) -> Bool {
        left.message == right.message && left.run == right.run && left.latest == right.latest && left.open == right.open && left.answer == right.answer
            && left.maker == right.maker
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
                    AndyRichText(AttributedString(ownerText))
                        .environment(\.andyNames, ownerNames)
                        .font(.body)
                        .lineSpacing(3)
                        .textSelection(.enabled)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .background(AndyTheme.ownerBubble, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                        .contextMenu {
                            Button("Copy", systemImage: "doc.on.doc") {
                                UIPasteboard.general.string = ownerText
                                AndyHaptics.light()
                            }
                            Button("Edit in composer", systemImage: "pencil") {
                                store.drafts[store.selectedThreadID] = ownerText
                                store.focusComposerToken += 1
                                AndyHaptics.light()
                            }
                        }
                }
                if message.waiting { AndyWaitingNote(message: message, store: store) }
            }
        }
        .modifier(AndyLaunchUp(on: message.id.hasPrefix("msg_pending_") || message.id.hasPrefix("msg_first_") || message.id.hasPrefix("msg_local_"), at: message.at))
        .accessibilityElement(children: message.waiting ? .contain : .combine)
        .accessibilityLabel("You: \(ownerText)")
    }

    /// The server has already picked these out of his words, single words included.
    private var ownerNames: [AndyName] {
        message.names.map { name in
            var name = name
            name.typed = name.typed ?? name.name
            return name
        }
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
        let stepRows = run.map { AndyStepRow.rows($0.progress) } ?? []
        return VStack(alignment: .leading, spacing: 11) {
            if let run, !stepRows.isEmpty {
                Button { withAnimation(AndyMotion.quick) { showSteps.toggle() } } label: {
                    HStack(spacing: 6) {
                        Text(summary(run, rows: stepRows))
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(showSteps ? 90 : 0))
                    }
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
                    .frame(minHeight: 28)
                    .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityIdentifier("andy-steps")
                if showSteps { AndyStepList(steps: run.progress, collapsed: 40).equatable() }
            }
            Group {
                if message.status == .streaming {
                    AndyLiveReply(words: store.liveText(for: message), names: message.names, onChoose: choose)
                } else {
                    AndyReplyText(text: message.text, streaming: false, names: message.names, onChoose: choose)
                }
            }
            .environment(\.andyAnswer, answer)
            .environment(\.andyMessage, message.id)
            .environment(\.andyAsk, { [store] prompt in store.askAndy(prompt: prompt) })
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
            // Older answers keep theirs under a long press, so the page is words and not buttons.
            if message.status != .streaming, latest || maker != nil { actions }
            if let approval = run?.approval, approval.status != .pending { AndyApprovalCard(approval: approval, compact: true) }
        }
        .accessibilityElement(children: .contain)
        .contextMenu {
            Button("Copy text", systemImage: "doc.on.doc") { copyPlain() }
            Button("Copy Markdown", systemImage: "chevron.left.forwardslash.chevron.right") { copy() }
            if message.status != .streaming, let reader { Button("Read aloud", systemImage: "speaker.wave.2") { reader.toggle(message) } }
            if message.status != .streaming { AndyShareChoices(message: message, title: store.currentThread?.title) }
            if latest, store.capabilities.commands {
                Button("Retry", systemImage: "arrow.clockwise") { Task { await store.send("/retry") } }
            }
            Button("Branch from here", systemImage: "arrow.triangle.branch") { branch() }
        }
    }

    private var choose: ((String) -> Void)? {
        // A question from a side thread is answered there, however far up it stands. The server takes the card away once it is.
        if let asker = AndyThreadReport.asker(message.text) {
            return { [store] answer in Task { await store.answer(message: message, askedIn: asker, with: answer) } }
        }
        guard open else { return nil }
        return { [store] answer in Task { await store.send(answer) } }
    }

    private func summary(_ run: AndyRun, rows: [AndyStepRow]) -> String {
        let count = rows.reduce(0) { $0 + ($1.said == nil ? $1.count : 0) }
        let steps = "\(count) \(count == 1 ? "step" : "steps")"
        guard let end = run.endedAt else { return steps }
        let seconds = Int(end.timeIntervalSince(run.startedAt))
        guard seconds >= 1 else { return steps }
        return "\(steps) in \(seconds < 60 ? "\(seconds)s" : AndyFormat.minutes(TimeInterval(seconds)))"
    }

    private var actions: some View {
        HStack(spacing: 2) {
            if latest {
                action(copied ? "checkmark" : "doc.on.doc", "Copy", "andy-copy-msg") { copy() }
                AndyReadButton(message: message)
                action("arrow.triangle.branch", "Branch from here", "andy-branch-msg") { branch() }
                Text(AndyFormat.stamp(message.at)).font(.caption2).foregroundStyle(AndyTheme.muted).padding(.leading, 5).accessibilityIdentifier("andy-said-at")
            }
            if let maker {
                Spacer(minLength: 8)
                HStack(spacing: 5) {
                    if let brand = maker.brand { AndyBrandMark(brand: brand, size: 11) }
                    Text(maker.line).font(.caption2).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("andy-answered-by")
            }
        }
        .padding(.leading, -10)
        .padding(.vertical, -6)
    }

    private func action(_ symbol: String, _ label: String, _ identifier: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Image(systemName: symbol).font(.system(size: 13)).foregroundStyle(AndyTheme.muted).frame(width: 38, height: 34).contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    private func branch() {
        guard let threadID = store.selectedThreadID else { return }
        let title = (store.currentThread?.title ?? "Conversation") + " branch"
        Task { await store.createSubThread(from: threadID, title: title, copyHistory: true) }
    }

    private func copy() {
        // This row may be behind a reply that is still arriving.
        UIPasteboard.general.string = message.status == .streaming ? store.liveText(for: message).text : message.text
        AndyHaptics.light()
        copied = true
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.4))
            copied = false
        }
    }

    private func copyPlain() {
        let source = message.status == .streaming ? store.liveText(for: message).text : message.text
        UIPasteboard.general.string = AndyText.plain(source)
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
        (Calendar.current.isDateInToday(date) ? "Today " : "") + AndyFormat.stamp(date)
    }

    static func shows(_ message: AndyMessage, after previous: AndyMessage?) -> Bool {
        guard let previous else { return true }
        return message.at.timeIntervalSince(previous.at) > 5 * 60
    }
}

/// The goal in one line, with its checklist and controls a tap away.
private struct AndyGoalBanner: View {
    @EnvironmentObject private var store: AndyStore
    let goal: AndyGoal
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 11) {
                ZStack {
                    Circle().stroke(AndyTheme.border, lineWidth: 2.4)
                    Circle().trim(from: 0, to: min(1, CGFloat(goal.turnsUsed) / CGFloat(max(1, goal.maxTurns))))
                        .stroke(AndyTheme.accent, style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 18, height: 18)
                Text(goal.objective).font(.callout.weight(.semibold)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                Text(goal.status == .paused ? "Paused" : "\(goal.turnsUsed) of \(goal.maxTurns)")
                    .font(.footnote).foregroundStyle(AndyTheme.muted).monospacedDigit()
            }
            ForEach(goal.subgoals) { item in
                HStack(alignment: .firstTextBaseline, spacing: 11) {
                    Image(systemName: item.done ? "checkmark" : "circle").font(.system(size: 10, weight: .semibold)).frame(width: 18)
                        .foregroundStyle(item.done ? AndyTheme.healthy : AndyTheme.muted)
                    Text(item.text).font(.footnote).foregroundStyle(item.done ? AndyTheme.muted : AndyTheme.text)
                }
            }
            HStack(spacing: 8) {
                Button(goal.status == .paused ? "Resume" : "Pause") { done(); Task { await store.send(goal.status == .paused ? "/goal resume" : "/goal pause") } }
                Button("Clear goal") { done(); Task { await store.send("/goal clear") } }
            }
            .buttonStyle(AndyPill(solid: false))
        }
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
