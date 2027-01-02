import LakesideCore
import SwiftUI

/// What is on Andy's desk: what needs an answer, what he is working on and what finished since the last look.
struct AndyDesk: Equatable {
    struct Need: Identifiable, Equatable {
        let id: String
        let threadID: String
        let title: String
        let text: String
        var approval = false
        var options: [String] = []
        /// What each answer leads to, for those that say so.
        var means: [String: String] = [:]
        /// Names the question as it stands, so one asked later is not taken for it.
        var asked = ""
        /// What he has to know before answering, in plain words.
        var about = ""
        var at: Date?
        /// Yes and no are its only answers, and nothing breaks with a yes.
        var plain = false

        var yesNo: Bool { options.map { $0.lowercased() } == ["yes", "no"] }
    }

    struct Job: Identifiable, Equatable {
        enum State: String { case working, resting, done, failed }

        let threadID: String
        let title: String
        let line: String
        var done = 0
        var total = 0
        var startedAt: Date?
        let state: State
        /// When it ended, or since when it stands still.
        var at: Date?
        var nextAt: Date?
        var waits = ""

        /// What a resting job waits for, and when he looks again.
        var rests: String {
            guard let nextAt else { return line }
            return (waits.isEmpty ? "Nothing for you to do" : waits) + ", next look " + AndyFormat.stamp(nextAt)
        }

        var id: String { threadID }
    }

    var needs: [Need] = []
    var working: [Job] = []
    /// Done and not put away yet. An older server only names the new ones.
    var finished: [Job] = []
    /// With Ultra on nothing asks. What could be decided lies here for when the reader wants it.
    var ready: [Need] = []
    /// Suggestions that were turned down.
    var later: Set<String> = []
    /// Whether he works through the board while nobody is here. Nil when the server cannot.
    var night: Bool?
    /// Whether he goes ahead with everything the owner asked for. Nil where the server does not know it.
    var ultra: Bool?

    var isEmpty: Bool { needs.isEmpty && working.isEmpty && finished.isEmpty && ready.isEmpty && night == nil }

    /// The desk in one line. The part that matters most comes first and is the loud one.
    var words: (loud: String, quiet: String) {
        let parts = [
            needs.isEmpty ? nil : "\(needs.count) \(needs.count == 1 ? "needs" : "need") you",
            working.isEmpty ? nil : working.contains { $0.state == .working } ? "\(working.filter { $0.state == .working }.count) working" : "\(working.count) waiting on results",
            finished.isEmpty ? nil : "\(finished.count) done",
            ready.isEmpty ? nil : "\(ready.count) ready"
        ].compactMap { $0 }
        guard !parts.isEmpty else { return night == nil ? ("", "") : ("Nothing needs you", night == true ? " · night shift on" : ultra == true ? " · ultra on" : "") }
        let mode = night == true ? "night shift on" : ultra == true ? "ultra on" : nil
        return (parts[0], (parts.dropFirst() + (parts.count < 3 ? [mode].compactMap { $0 } : [])).map { " · " + $0 }.joined())
    }
}

extension AndyDesk {
    init(_ value: JSONValue) {
        func read(_ rows: JSONValue) -> [Need] { rows.array.compactMap { item in
            guard let id = nonempty(item["id"]), let threadID = nonempty(item["threadId"]), let title = nonempty(item["title"]) else { return nil }
            return Need(id: id, threadID: threadID, title: title, text: item["text"].string, approval: item["kind"].string == "approval", options: item["options"].array.map(\.string).filter { !$0.isEmpty },
                        means: item["choices"].array.reduce(into: [:]) { if let words = nonempty($1["detail"]) { $0[$1["label"].string] = words } }, asked: item["asked"].string, about: item["about"].string,
                        at: AndyWire.date(item["at"]), plain: item["plain"] == .bool(true))
        } }
        needs = read(value["needs"])
        ready = read(value["ready"])
        working = value["working"].array.compactMap(Job.init)
        finished = (value["over"].array.isEmpty ? value["finished"] : value["over"]).array.compactMap(Job.init)
        later = Set(value["later"].array.map(\.string))
        if case .bool(let on) = value["night"]["on"] { night = on }
        if case .bool(let on) = value["ultra"]["on"] { ultra = on }
    }

    static func sample(now: Date = Date()) -> AndyDesk {
        AndyDesk(
            needs: [Need(id: "thr_brief", threadID: "thr_brief", title: "Old household money", text: "Convert the old currency one for one, or at the rate from the day it changed?", options: ["One for one", "That day's rate", "Show me both"], at: now.addingTimeInterval(-4300)),
                    Need(id: "thr_pages", threadID: "thr_pages", title: "Party page speed", text: "Merge the faster party page?", options: ["Yes", "No"],
                         means: ["Yes": "It goes into the next game update.", "No": "The draft stays open."], asked: "msg_pages",
                         about: "Party pages take about four seconds to open today. I would pick Yes: it is tested and easy to undo.", at: now.addingTimeInterval(-9000), plain: true),
                    Need(id: "thr_night", threadID: "thr_night", title: "Overnight: slow vote page", text: "Ship the quicker vote page?", options: ["Yes", "No"],
                         means: ["Yes": "It goes live with the next release.", "No": "It stays a draft."], asked: "msg_night", at: now.addingTimeInterval(-30_000), plain: true)],
            working: [
                Job(threadID: "thr_turn", title: "Turn health check", line: "Checking the worker log", done: 3, total: 5, startedAt: now.addingTimeInterval(-720), state: .working),
                Job(threadID: "thr_worker_sub", title: "Treasury step review", line: "Waiting for the next release", state: .resting, at: now.addingTimeInterval(-1560), nextAt: now.addingTimeInterval(2040), waits: "Waiting for the next release")
            ],
            finished: [Job(threadID: "thr_deploy", title: "Runoff pages", line: "Fixed and checked", state: .done, at: now.addingTimeInterval(-1800)),
                       Job(threadID: "thr_ring", title: "Map colours", line: "Live since the last release", state: .done, at: now.addingTimeInterval(-90_000))],
            night: false,
            ultra: false
        )
    }
}

extension AndyDesk.Job {
    init?(_ value: JSONValue) {
        guard let threadID = nonempty(value["threadId"]), let title = nonempty(value["title"]) else { return nil }
        self.threadID = threadID
        self.title = title
        line = value["line"].string
        done = Int(value["done"].number ?? 0)
        total = Int(value["total"].number ?? 0)
        startedAt = AndyWire.date(value["startedAt"])
        state = State(rawValue: value["state"].string) ?? .working
        at = AndyWire.date(value["at"]) ?? AndyWire.date(value["since"])
        nextAt = AndyWire.date(value["nextAt"])
        waits = value["waits"].string
    }
}

/// Puts things side by side and starts a new line when one is full.
struct AndyWrap: Layout {
    var gap: CGFloat = 8

    private func placed(_ width: CGFloat, _ views: Subviews) -> (spots: [CGRect], height: CGFloat) {
        var spots: [CGRect] = [], x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0
        for view in views {
            let wanted = view.sizeThatFits(.unspecified)
            let size = wanted.width <= width ? wanted : view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width {
                x = 0
                y += tall + gap
                tall = 0
            }
            spots.append(CGRect(x: x, y: y, width: min(width, size.width), height: size.height))
            x += size.width + gap
            tall = max(tall, size.height)
        }
        return (spots, y + tall)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        return CGSize(width: width, height: placed(width, subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, spot) in zip(subviews, placed(bounds.width, subviews).spots) {
            view.place(at: CGPoint(x: bounds.minX + spot.minX, y: bounds.minY + spot.minY), proposal: ProposedViewSize(spot.size))
        }
    }
}

/// One small bar for each step of his plan. A long plan is drawn as eight.
private struct AndyPips: View {
    let done: Int
    let total: Int

    var body: some View {
        let shown = min(8, total), full = total > 0 ? done * shown / total : 0
        HStack(spacing: 3) {
            ForEach(0..<shown, id: \.self) { step in
                Capsule().fill(step < full ? AndyTheme.healthy : step == full ? AndyTheme.accent : AndyTheme.border).frame(width: 11, height: 4)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("\(done) of \(total) steps done")
    }
}

/// One line on top of the main chat. Opened, it lies over the conversation and nothing underneath moves.
struct AndyDeskLine: View {
    @Binding var open: Bool
    @EnvironmentObject private var store: AndyStore
    @State private var tall: CGFloat = 0
    @State private var settling: String?
    /// The list and the switches under it reach down to just above the message box, never behind it.
    private static func most(_ desk: AndyDesk) -> CGFloat { UIScreen.main.bounds.height * (desk.ultra == nil ? 0.52 : 0.4) }

    var body: some View {
        let desk = store.deskNow
        if !desk.isEmpty {
            line(desk)
                .andyGlass(radius: 22, interactive: true)
                .opacity(open ? 0 : 1)
                .accessibilityHidden(open)
                .overlay(alignment: .top) {
                    if open {
                        VStack(spacing: 0) {
                            line(desk)
                            ScrollView {
                                list(desk).onGeometryChange(for: CGFloat.self) { $0.size.height.rounded() } action: { tall = $0 }
                            }
                            .scrollBounceBehavior(.basedOnSize)
                            .frame(height: min(tall, AndyDeskLine.most(desk)))
                            if let on = desk.night {
                                if tall > 1 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                                if let ultra = desk.ultra { mode(ultra, .ultra) }
                                mode(on, .night)
                            }
                        }
                        .background(AndyTheme.solid, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                        .overlay { RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(AndyEdge.light, lineWidth: 0.8).allowsHitTesting(false) }
                        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                        .shadow(color: AndyTheme.shadow, radius: 22, y: 10)
                        .transition(.andyDrop)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("andy-desk-list")
                    }
                }
                .padding(.horizontal, 14)
                .zIndex(1)
                .onDisappear { open = false }
        }
    }

    private func line(_ desk: AndyDesk) -> some View {
        let words = desk.words
        return Button {
            AndyHaptics.light()
            withAnimation(AndyMotion.settle) { open.toggle() }
        } label: {
            HStack(spacing: 8) {
                (Text(words.loud).fontWeight(.semibold) + Text(words.quiet).foregroundStyle(AndyTheme.muted)).lineLimit(1)
                Spacer(minLength: 6)
                Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(AndyTheme.muted).rotationEffect(.degrees(open ? 180 : 0))
            }
            .font(.subheadline)
            .foregroundStyle(AndyTheme.text)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(words.loud + words.quiet.replacingOccurrences(of: " · ", with: ", "))
        .accessibilityValue(open ? "Open" : "Closed")
        .accessibilityIdentifier("andy-desk")
    }

    private func list(_ desk: AndyDesk) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            let plain = (desk.needs + desk.ready).filter(\.plain)
            if !desk.ready.isEmpty || plain.count > 1 {
                group(desk.ready.isEmpty ? "\(plain.count) of these only need a yes or no." : "Ready when you want it. Nothing is urgent.") {
                    if plain.count > 1 {
                        Button("Yes to all \(plain.count)") {
                            AndyHaptics.light()
                            Task { [store] in await store.yesToAll(plain) }
                        }
                        .buttonStyle(AndyPill()).accessibilityIdentifier("andy-desk-yes-all")
                    }
                }
            }
            ForEach(desk.needs + desk.ready) { need($0) }
            ForEach(desk.working) { job($0) }
            if !desk.finished.isEmpty {
                group(desk.finished.count == 1 ? "Finished." : "\(desk.finished.count) finished.") {
                    if desk.finished.count > 1 {
                        Button("Archive all") {
                            AndyHaptics.light()
                            Task { [store] in await store.archiveJobs(desk.finished.map(\.threadID)) }
                        }
                        .buttonStyle(AndyPill(solid: false)).accessibilityIdentifier("andy-desk-archive-all")
                    }
                }
                ForEach(desk.finished) { over($0) }
            }
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// One short line over a few rows, with one button for all of them.
    private func group(_ words: String, @ViewBuilder button: () -> some View) -> some View {
        HStack(spacing: 10) {
            Text(words).font(.footnote).foregroundStyle(AndyTheme.muted)
            Spacer(minLength: 0)
            button()
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 42)
    }

    /// A job that is done says so, and asks only to be put away.
    private func over(_ done: AndyDesk.Job) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            job(done)
            HStack(spacing: 8) {
                Button("Archive") {
                    AndyHaptics.light()
                    Task { [store] in await store.archiveJobs([done.threadID]) }
                }
                .accessibilityIdentifier("andy-desk-archive-\(done.threadID)")
                Button("Tell Andy") {
                    AndyHaptics.light()
                    open = false
                    store.openThread(done.threadID)
                    store.focusComposerToken += 1
                }
                .accessibilityIdentifier("andy-desk-tell-\(done.threadID)")
            }
            .buttonStyle(AndyPill(solid: false))
            .padding(.leading, 39)
            .padding(.bottom, 8)
        }
    }

    private enum Mode {
        case ultra, night

        var title: String { self == .ultra ? "Ultra" : "Night shift" }
        var symbol: String { self == .ultra ? "bolt" : "moon" }

        func words(_ on: Bool) -> String {
            switch (self, on) {
            case (.ultra, true): "Nothing asks you. The Workboard lists what went through and why."
            case (.ultra, false): "For while you are awake. What you asked for ships without asking."
            case (.night, true): "He fixes broken turns himself. Other fixes are ready in the morning."
            case (.night, false): "For while you sleep. One tap ships his fixes in the morning."
            }
        }
    }

    private func mode(_ on: Bool, _ mode: Mode) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { next in
            AndyHaptics.light()
            Task { [store] in
                if mode == .ultra { await store.setUltra(next) } else { await store.setNight(next) }
            }
        })) {
            HStack(alignment: .firstTextBaseline, spacing: 11) {
                Image(systemName: mode.symbol).font(.system(size: 13)).foregroundStyle(AndyTheme.muted).frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(mode.title).font(.callout.weight(.medium))
                    Text(mode.words(on)).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .tint(AndyTheme.toggle)
        .padding(.horizontal, 18)
        .padding(.vertical, 11)
        .accessibilityIdentifier(mode == .ultra ? "andy-desk-ultra" : "andy-desk-night")
    }

    private func need(_ need: AndyDesk.Need) -> some View {
        let approval = need.approval ? store.needs.first { $0.id == need.id } : nil
        return HStack(alignment: .firstTextBaseline, spacing: 11) {
            AndyStateRing(status: .waiting, size: 15).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1.5 }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Button { go(need) } label: { Text(need.title).font(.callout.weight(.semibold)).multilineTextAlignment(.leading) }
                        .buttonStyle(AndyPress())
                    Spacer(minLength: 0)
                    if let at = need.at { Text(AndyFormat.stamp(at)).font(.caption).foregroundStyle(AndyTheme.muted).fixedSize() }
                    if !need.asked.isEmpty {
                        Button {
                            AndyHaptics.light()
                            Task { [store] in await store.close(need) }
                        } label: {
                            Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(AndyTheme.muted).frame(width: 32, height: 28).contentShape(Rectangle())
                        }
                        .buttonStyle(AndyPress())
                        .accessibilityLabel("Take this off the list")
                        .accessibilityIdentifier("andy-desk-close-\(need.id)")
                    }
                }
                Text(need.text).font(.subheadline).foregroundStyle(AndyTheme.text.opacity(0.86)).fixedSize(horizontal: false, vertical: true)
                if !need.about.isEmpty {
                    Text(need.about).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
                if let words = approval?.summary, !words.isEmpty {
                    Text(words).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
                ForEach(need.options.filter { need.means[$0] != nil }, id: \.self) { option in
                    (Text(option + ": ").fontWeight(.semibold) + Text(need.means[option] ?? "")).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
                AndyWrap {
                    if let approval, !approval.question, let yes = approval.choices.first(where: { $0.style == .primary }), let no = approval.choices.first(where: { $0.style == .destructive }) {
                        Button("Yes") { settle(approval, yes) }.buttonStyle(AndyPill()).disabled(settling != nil).accessibilityIdentifier("andy-desk-yes-\(need.id)")
                        Button("No") { settle(approval, no) }.buttonStyle(AndyPill(solid: false)).disabled(settling != nil).accessibilityIdentifier("andy-desk-no-\(need.id)")
                        askButton("Ask a question", need)
                    } else if let approval, approval.question {
                        ForEach(approval.choices) { choice in
                            Button(choice.label) { settle(approval, choice) }.buttonStyle(AndyPill(solid: choice.id == approval.choices.first?.id)).disabled(settling != nil)
                                .accessibilityIdentifier("andy-desk-choice-\(choice.id)")
                        }
                        askButton("Ask a question", need)
                    } else if need.approval || need.options.isEmpty {
                        Button(need.approval ? "Review" : "Answer") { go(need) }
                            .buttonStyle(AndyPill())
                            .accessibilityIdentifier("andy-desk-open-\(need.id)")
                    } else {
                        ForEach(Array(need.options.enumerated()), id: \.offset) { index, option in
                            Button(option) {
                                AndyHaptics.light()
                                Task { [store] in await store.answer(need, with: option) }
                            }
                            .buttonStyle(AndyPill(solid: index == 0))
                            .accessibilityIdentifier("andy-desk-answer-\(index)")
                        }
                        askButton(need.yesNo ? "Ask a question" : "Something else", need)
                    }
                }
                .padding(.top, 6)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(store.desk.ultra == true ? AndyTheme.hairline.opacity(0.5) : AndyTheme.warning.opacity(0.13), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
        .padding(.bottom, 3)
    }

    private func askButton(_ words: String, _ need: AndyDesk.Need) -> some View {
        Button(words) {
            AndyHaptics.light()
            open = false
            store.askAbout(need)
        }
        .buttonStyle(AndyPill(solid: false))
        .accessibilityIdentifier("andy-desk-ask-\(need.id)")
    }

    private func settle(_ approval: AndyApproval, _ choice: AndyApprovalChoice) {
        AndyHaptics.light()
        settling = approval.id
        Task { [store] in
            await store.settle(approval, choice)
            settling = nil
        }
    }

    private func go(_ need: AndyDesk.Need) {
        AndyHaptics.light()
        open = false
        if need.approval, let approval = store.needs.first(where: { $0.id == need.id }) { store.review(approval) } else {
            // The question itself, which can stand further up than the newest words.
            store.openMessage(need.asked.hasPrefix("msg_") ? need.asked : nil, in: need.threadID)
        }
    }

    private func job(_ job: AndyDesk.Job) -> some View {
        let run = store.activeRun(in: job.threadID)
        return Button {
            AndyHaptics.light()
            open = false
            store.openThread(job.threadID)
        } label: {
            HStack(spacing: 11) {
                Group {
                    switch job.state {
                    case .working: AndyStateRing(status: .running, size: 15)
                    case .resting: Image(systemName: "clock").font(.system(size: 13)).foregroundStyle(AndyTheme.muted)
                    case .done: Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(AndyTheme.healthy)
                    case .failed: Image(systemName: "exclamationmark.triangle").font(.system(size: 12, weight: .semibold)).foregroundStyle(AndyTheme.warning)
                    }
                }
                .frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(job.title).font(.callout.weight(.medium)).lineLimit(1)
                    Text(job.state == .working ? run?.doing ?? job.line : job.state == .resting ? job.rests : job.line).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(job.state == .resting ? 2 : 1).multilineTextAlignment(.leading)
                }
                Spacer(minLength: 8)
                if job.total > 0 { AndyPips(done: job.done, total: job.total) }
                if let startedAt = job.startedAt { AndyElapsed(since: startedAt).font(.caption).foregroundStyle(AndyTheme.muted) } else if let at = job.at { Text(AndyFormat.stamp(at)).font(.caption).foregroundStyle(AndyTheme.muted).fixedSize() }
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress(opens: true))
        .accessibilityIdentifier("andy-desk-job-\(job.threadID)")
    }
}

// MARK: - One request in parts

private struct AndySplitsKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// Jobs offered side by side are one list here.
    var andySplits: Bool {
        get { self[AndySplitsKey.self] }
        set { self[AndySplitsKey.self] = newValue }
    }
}

/// A block, or the offers that stand where it was.
struct AndyPart: Equatable {
    let block: AndyBlock
    var offers: [AndyThreadOffer] = []

    /// Offers with nothing between them become one part.
    static func grouped(_ blocks: [AndyBlock], splits: Bool) -> [AndyPart] {
        blocks.reduce(into: []) { parts, block in
            guard splits, case .thread(let offer) = block else { return parts.append(AndyPart(block: block)) }
            if let last = parts.indices.last, !parts[last].offers.isEmpty { parts[last].offers.append(offer) } else { parts.append(AndyPart(block: block, offers: [offer])) }
        }
    }
}

/// The parts of one request, or the things he would do next. Each row turns into the live thread when it starts.
struct AndySplitCard: View {
    let offers: [AndyThreadOffer]
    @EnvironmentObject private var store: AndyStore
    @Environment(\.andyMessage) private var message

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(offers.enumerated()), id: \.offset) { index, offer in
                let card = "\(message):\(offer.index)"
                if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7).padding(.horizontal, 10) }
                if let thread = store.sideThread(card) {
                    AndySplitRow(thread: thread, why: offer.why).transition(.opacity)
                } else {
                    AndyIdeaRow(offer: offer, card: card, said: store.message(message)?.at).transition(.opacity)
                }
            }
        }
        .padding(5)
        .frame(maxWidth: .infinity)
        .andyCard(radius: 22)
        .animation(AndyMotion.settle, value: offers.map { store.sideThread("\(message):\($0.index)")?.id })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-split")
    }
}

private struct AndySplitRow: View {
    let thread: AndyThread
    let why: String
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        let run = store.activeRun(in: thread.id), ended = run == nil && ["done", "failed", "waiting"].contains(thread.job ?? "")
        Button {
            AndyHaptics.light()
            store.openThread(thread.id)
        } label: {
            HStack(spacing: 11) {
                Group {
                    if let run { AndyStateRing(status: run.status, size: 15) }
                    else if thread.job == "done" { Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(AndyTheme.healthy) }
                    else if thread.job == "failed" { Image(systemName: "exclamationmark.triangle").font(.system(size: 12, weight: .semibold)).foregroundStyle(AndyTheme.warning) }
                    else if thread.job == nil { Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 13)).foregroundStyle(AndyTheme.muted) }
                    else { AndyStateRing(status: thread.job == "waiting" ? .waiting : .queued, size: 15) }
                }
                .frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(thread.title).font(.callout.weight(.semibold)).lineLimit(1)
                    Text(run?.approval.flatMap { $0.status == .pending ? $0.smart.headline : nil } ?? run?.doing ?? (ended || why.isEmpty ? thread.preview : why))
                        .font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                        .contentTransition(.opacity)
                }
                Spacer(minLength: 8)
                if run?.status == .waiting {
                    Text("Review").font(.footnote.weight(.semibold)).foregroundStyle(AndyTheme.warning)
                } else if let run {
                    AndyElapsed(since: run.startedAt).font(.caption).foregroundStyle(AndyTheme.muted)
                } else {
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(AndyTheme.muted)
                }
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress(depth: 0.98, opens: true))
        .accessibilityIdentifier("andy-side-\(thread.id)")
    }
}

/// Something he would do, which waits for a yes. Tapping the words shows all of it and lets it be changed.
private struct AndyIdeaRow: View {
    /// How long a thread he starts himself may take to arrive.
    private static let arrives: TimeInterval = 30

    let offer: AndyThreadOffer
    let card: String
    let said: Date?
    @EnvironmentObject private var store: AndyStore
    @State private var title = ""
    @State private var goal = ""
    @State private var editing = false
    @State private var starting = false
    @State private var late = false
    @State private var trouble: String?

    private var coming: Bool { offer.start && !late && Date().timeIntervalSince(said ?? .distantPast) < Self.arrives }

    var body: some View {
        if coming {
            HStack(spacing: 11) {
                AndyStateRing(status: .queued, size: 15).frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(offer.title).font(.callout.weight(.semibold)).lineLimit(1)
                    Text(offer.why.isEmpty ? "Starting" : offer.why).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 56)
            .task {
                try? await Task.sleep(for: .seconds(Self.arrives))
                if !Task.isCancelled { late = true }
            }
        } else if offer.start, Date().timeIntervalSince(said ?? .distantPast) > 3600 {
            // It ran long ago and was put away since, so there is nothing to start.
            HStack(spacing: 11) {
                AndyStateRing(status: nil, size: 15).frame(width: 18)
                Text(offer.title).font(.callout.weight(.medium)).foregroundStyle(AndyTheme.muted).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 44)
        } else {
            idea
        }
    }

    private var idea: some View {
        let later = store.desk.later.contains(card)
        return VStack(alignment: .leading, spacing: 11) {
            Button { withAnimation(AndyMotion.quick) { editing.toggle() } } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title.isEmpty ? offer.title : title).font(.callout.weight(.semibold))
                    Text(offer.why.isEmpty ? offer.goal : offer.why).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(editing ? nil : 3)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            .opacity(later ? 0.6 : 1)
            .accessibilityHint("Shows what he would do")
            .accessibilityIdentifier("andy-idea-\(offer.index)")
            if editing {
                TextField("Title", text: $title).font(.callout.weight(.medium)).accessibilityIdentifier("andy-offer-title")
                TextField("What he should do", text: $goal, axis: .vertical).font(.callout).lineLimit(3...12).accessibilityIdentifier("andy-offer-goal")
            }
            if let trouble { Text(trouble).font(.footnote).foregroundStyle(AndyTheme.warning).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 9) {
                Button(starting ? "Starting" : "Start") { start() }
                    .buttonStyle(AndyPill(solid: !later))
                    .disabled(starting)
                    .accessibilityIdentifier("andy-offer-start")
                if later {
                    Text("Not now").font(.footnote).foregroundStyle(AndyTheme.muted)
                } else {
                    Button("Not now") {
                        AndyHaptics.light()
                        Task { [store] in await store.notNow(card) }
                    }
                    .buttonStyle(AndyPill(solid: false))
                    .disabled(starting)
                    .accessibilityIdentifier("andy-offer-later")
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear {
            guard title.isEmpty else { return }
            title = offer.title
            goal = offer.goal
        }
    }

    private func start() {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines), work = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        AndyHaptics.light()
        editing = false
        starting = true
        trouble = nil
        Task {
            do {
                try await store.startSideThread(card: card, title: name.isEmpty ? offer.title : name, goal: work.isEmpty ? offer.goal : work, effort: offer.effort, named: !name.isEmpty && name != offer.title)
            } catch {
                trouble = (error as? AndyAPIError)?.message ?? "This did not start. Try again in a moment."
            }
            starting = false
        }
    }
}
