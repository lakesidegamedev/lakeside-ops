import LakesideCore
import SwiftUI

/// A side thread Andy offers in the main chat, before it exists.
struct AndyThreadOffer: Equatable {
    let title: String
    let goal: String
    let effort: AndyEffort?
    /// Its place among the offers in the same reply.
    var index = 0
    /// One short line on why it is worth doing.
    let why: String
    /// He starts this one himself.
    let start: Bool

    init?(_ value: JSONValue) {
        guard let title = nonempty(value["title"]), let goal = nonempty(value["goal"]) else { return nil }
        self.title = title
        self.goal = goal
        effort = AndyEffort(rawValue: value["effort"].string)
        why = value["why"].string
        start = value["start"].bool
    }

    /// Gives every offer in a reply its number.
    static func numbered(_ blocks: [AndyBlock]) -> [AndyBlock] {
        var next = 0
        return blocks.map { block in
            guard case .thread(var offer) = block else { return block }
            offer.index = next
            next += 1
            return .thread(offer)
        }
    }
}

/// How a side thread ended, shown in the main chat.
struct AndyThreadReport: Equatable {
    /// The side thread behind a question that stands in the main chat.
    static func asker(_ text: String) -> String? {
        guard text.hasPrefix("```report\n"), text.contains("```ask\n"), case .report(let report)? = AndyBlockParser.parse(text).first, report.waits else { return nil }
        return report.thread
    }

    /// The question the owner can still answer. Notes that arrive under it do not take it away, only the owner's own words or a newer question do.
    static func open(in messages: [AndyMessage]) -> String? {
        for message in messages.reversed() {
            if message.role == .owner { return nil }
            if asks(message) { return message.id }
        }
        return nil
    }

    /// What the owner said to a question, also when a note arrived in between.
    static func reply(to index: Int, in messages: [AndyMessage]) -> String? {
        guard messages.indices.contains(index), messages[index].role == .andy else { return nil }
        let after = messages.dropFirst(index + 1)
        guard let next = after.first else { return nil }
        if next.role == .owner { return next.text }
        guard asks(messages[index]) else { return nil }
        return after.first { $0.role == .owner || asks($0) }.flatMap { $0.role == .owner ? $0.text : nil }
    }

    private static func asks(_ message: AndyMessage) -> Bool {
        message.role == .andy && message.text.contains("```ask\n") && !message.text.contains("```report\n")
    }

    let thread: String
    let title: String
    let line: String
    let worked: Bool
    /// He cannot go on without an answer.
    let waits: Bool

    init?(_ value: JSONValue) {
        guard let thread = nonempty(value["thread"]), let title = nonempty(value["title"]) else { return nil }
        self.thread = thread
        self.title = title
        line = Self.plain(value["line"].string)
        worked = value["state"].string != "failed"
        waits = value["state"].string == "waiting"
    }

    /// "[words](address)" becomes "words". One cut off halfway loses its address too.
    static func plain(_ line: String) -> String {
        var out = "", rest = Substring(line)
        while let open = rest.firstIndex(of: "["), let close = rest[open...].range(of: "](") {
            out += rest[..<open]
            out += rest[rest.index(after: open)..<close.lowerBound]
            guard let end = rest[close.upperBound...].firstIndex(of: ")") else { return out }
            rest = rest[rest.index(after: end)...]
        }
        return out + rest
    }

    /// The card is the whole message, so putting it away leaves no gap.
    static func alone(in text: String) -> AndyThreadReport? {
        guard text.hasPrefix("```report\n"), text.hasSuffix("\n```") else { return nil }
        let body = text.dropFirst("```report\n".count).dropLast("\n```".count)
        return (try? JSONDecoder().decode(JSONValue.self, from: Data(body.utf8))).flatMap(AndyThreadReport.init)
    }
}

private struct AndyMessageKey: EnvironmentKey { static let defaultValue = "" }

extension EnvironmentValues {
    /// The reply a card belongs to.
    var andyMessage: String {
        get { self[AndyMessageKey.self] }
        set { self[AndyMessageKey.self] = newValue }
    }
}

/// The offer, then the live thread once it is started. It is the same card all along.
struct AndyThreadCard: View {
    static let decline = "Do it here instead."

    let offer: AndyThreadOffer
    @EnvironmentObject private var store: AndyStore
    @Environment(\.andyMessage) private var message
    @Environment(\.andyAnswer) private var answer
    @State private var title = ""
    @State private var goal = ""
    @State private var effort: AndyEffort?
    @State private var editing = false
    @State private var starting = false
    @State private var trouble: String?
    @FocusState private var focused: Bool

    private var card: String { "\(message):\(offer.index)" }

    var body: some View {
        Group {
            if let thread = store.sideThread(card) {
                AndyThreadLive(thread: thread).transition(.opacity)
            } else {
                proposal.transition(.opacity)
            }
        }
        .animation(AndyMotion.settle, value: store.sideThread(card)?.id)
        .onAppear {
            guard title.isEmpty else { return }
            title = offer.title
            goal = offer.goal
            effort = offer.effort
        }
    }

    private var proposal: some View {
        VStack(alignment: .leading, spacing: 13) {
            Label("New thread", systemImage: "bubble.left.and.bubble.right").font(.footnote).foregroundStyle(AndyTheme.muted)
            if editing {
                TextField("Title", text: $title).font(.headline).focused($focused).accessibilityIdentifier("andy-offer-title")
                TextField("What he should do", text: $goal, axis: .vertical).font(.callout).lineLimit(3...12).accessibilityIdentifier("andy-offer-goal")
            } else {
                Text(title.isEmpty ? offer.title : title).font(.headline)
                Text(goal.isEmpty ? offer.goal : goal).font(.callout).foregroundStyle(AndyTheme.muted).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
            }
            Menu {
                Button("Auto") { effort = nil }
                ForEach(AndyEffort.allCases) { level in Button(level.name) { effort = level } }
            } label: {
                HStack(spacing: 6) {
                    Text("Effort: \(effort?.name ?? "Auto")")
                    Image(systemName: "chevron.up.chevron.down").font(.caption2)
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(effort?.tint ?? AndyTheme.muted)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
            }
            .accessibilityIdentifier("andy-offer-effort")
            if let trouble { Text(trouble).font(.footnote).foregroundStyle(AndyTheme.warning).fixedSize(horizontal: false, vertical: true) }
            if answer == Self.decline {
                Text("Kept in this chat").font(.footnote).foregroundStyle(AndyTheme.muted)
            } else {
                HStack(spacing: 9) {
                    Button(starting ? "Starting" : "Start") { start() }
                        .buttonStyle(AndyPill())
                        .disabled(starting || title.trimmingCharacters(in: .whitespaces).isEmpty || goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("andy-offer-start")
                    Button(editing ? "Done" : "Edit") {
                        withAnimation(AndyMotion.quick) { editing.toggle() }
                        focused = editing
                    }
                    .buttonStyle(AndyPill(solid: false))
                    .disabled(starting)
                    .accessibilityIdentifier("andy-offer-edit")
                    if answer == nil, !editing {
                        Button("Keep it here") { Task { await store.send(Self.decline) } }
                            .buttonStyle(AndyPill(solid: false))
                            .disabled(starting)
                            .accessibilityIdentifier("andy-offer-keep")
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 22)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-offer")
    }

    private func start() {
        AndyHaptics.light()
        editing = false
        focused = false
        starting = true
        trouble = nil
        Task {
            do {
                try await store.startSideThread(card: card, title: title, goal: goal, effort: effort, named: title != offer.title)
            } catch {
                trouble = (error as? AndyAPIError)?.message ?? "This did not start. Try again in a moment."
            }
            starting = false
        }
    }
}

/// A side thread seen from the main chat: what it is doing, what it needs, or how it ended.
struct AndyThreadLive: View {
    let thread: AndyThread
    @EnvironmentObject private var store: AndyStore

    private var run: AndyRun? { store.activeRun(in: thread.id) }

    var body: some View {
        Button {
            AndyHaptics.light()
            store.openThread(thread.id)
        } label: {
            HStack(spacing: 13) {
                if let run { AndyStateRing(status: run.status) } else {
                    Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 15)).foregroundStyle(AndyTheme.muted).frame(width: 18)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(thread.title).font(.callout.weight(.semibold)).lineLimit(1)
                    Text(run?.approval.flatMap { $0.status == .pending ? $0.smart.headline : nil } ?? run?.doing ?? thread.preview)
                        .font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(run?.status == .waiting ? 2 : 1).multilineTextAlignment(.leading)
                }
                Spacer(minLength: 8)
                if run?.status == .waiting {
                    Text("Review").font(.footnote.weight(.semibold)).foregroundStyle(AndyTheme.onPrimary)
                        .padding(.horizontal, 15).frame(height: 34).background(AndyTheme.primary, in: Capsule())
                } else if let run {
                    AndyElapsed(since: run.startedAt).font(.footnote).foregroundStyle(AndyTheme.muted)
                } else {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(AndyTheme.muted)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 62)
            .contentShape(Rectangle())
            .andyCard(radius: 22)
        }
        .buttonStyle(AndyPress(depth: 0.98, opens: true))
        .accessibilityIdentifier("andy-side-\(thread.id)")
    }
}

/// One quiet line for each finished thread. It only shows a tick once nothing is left to land, and a swipe puts the line
/// away. The thread and whatever Andy still watches for it carry on.
struct AndyThreadReportCard: View {
    let report: AndyThreadReport
    @EnvironmentObject private var store: AndyStore
    @Environment(\.andyMessage) private var message

    /// What his work in that thread is still waiting for.
    private var pending: AndyWatch? { store.unfinished(in: report.thread) }

    /// He asked something, and it has not been answered since.
    private var waits: Bool { report.waits && store.threads.first { $0.id == report.thread }?.job == "waiting" }

    var body: some View {
        let pending = self.pending
        Button {
            AndyHaptics.light()
            store.openThread(report.thread)
        } label: {
            HStack(spacing: 11) {
                Group {
                    if let pending {
                        AndyStateRing(status: pending.state == .trouble ? .failed : pending.state == .ready ? .waiting : .running, size: 14)
                    } else if waits {
                        AndyStateRing(status: .waiting, size: 14)
                    } else if report.waits {
                        Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 13)).foregroundStyle(AndyTheme.muted)
                    } else {
                        Image(systemName: report.worked ? "checkmark" : "exclamationmark.triangle")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(report.worked ? AndyTheme.healthy : AndyTheme.warning)
                    }
                }
                .frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(report.title).font(.subheadline.weight(.medium)).lineLimit(1)
                    let line = pending?.title ?? report.line
                    if !line.isEmpty { Text(line).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(pending == nil ? 2 : 1).multilineTextAlignment(.leading) }
                }
                Spacer(minLength: 6)
                if let at = store.threads.first(where: { $0.id == report.thread })?.updatedAt {
                    Text(AndyFormat.stamp(at)).font(.caption).foregroundStyle(AndyTheme.muted).fixedSize()
                }
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(AndyTheme.muted)
            }
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .contextMenu {
            Button("Put away", systemImage: "eye.slash") { store.putAway(report, message: message) }
        }
        .modifier(AndyTuck(hide: { [store] in store.putAway(report, message: message) }))
        .accessibilityIdentifier("andy-report-\(report.thread)")
    }
}

/// Which messages are worth showing.
enum AndyTranscript {
    /// Words stopped before an answer and then sent again show once.
    static func shown(_ messages: [AndyMessage], away: (AndyMessage) -> Bool = { _ in false }) -> [AndyMessage] {
        let list = messages.filter { !($0.role == .andy && ($0.text.isEmpty || away($0))) }
        var hidden: Set<String> = []
        for (index, message) in list.enumerated() where message.role == .owner {
            guard let next = list[(index + 1)...].firstIndex(where: { $0.role == .owner }), list[next].text == message.text else { continue }
            let between = list[(index + 1)..<next]
            guard !between.isEmpty, between.allSatisfy({ $0.status == .cancelled || $0.status == .failed }) else { continue }
            hidden.insert(message.id)
            hidden.formUnion(between.map(\.id))
        }
        return hidden.isEmpty ? list : list.filter { !hidden.contains($0.id) }
    }
}

/// Which conversations have news the owner has not opened.
struct AndyReadMarks: Equatable {
    private static let key = "andy-read-marks"
    private static let since = "andy-read-since"
    private var marks: [String: Double]
    private let start: Double

    init(defaults: UserDefaults = .standard) {
        marks = defaults.dictionary(forKey: Self.key) as? [String: Double] ?? [:]
        if defaults.double(forKey: Self.since) == 0 { defaults.set(Date().timeIntervalSince1970, forKey: Self.since) }
        start = defaults.double(forKey: Self.since)
    }

    func isNew(_ id: String, _ updated: Date) -> Bool { updated.timeIntervalSince1970 > (marks[id] ?? start) + 1 }

    mutating func read(_ id: String, at date: Date = Date(), defaults: UserDefaults = .standard) {
        marks[id] = date.timeIntervalSince1970
        if marks.count > 300 { marks = Dictionary(uniqueKeysWithValues: marks.sorted { $0.value > $1.value }.prefix(200).map { ($0.key, $0.value) }) }
        defaults.set(marks, forKey: Self.key)
    }
}
