import LakesideCore
import SwiftUI

/// A pull request Andy is following after he published it, as the server tells it.
struct AndyWatch: Identifiable, Equatable {
    enum State: String {
        case watching, checking, ready, done, trouble, replaced
    }

    struct Step: Identifiable, Equatable {
        enum State: String {
            case done, now, next, failed
        }

        let id: String
        let label: String
        let state: State
    }

    let id: String
    let threadID: String
    var threadTitle = ""
    var parentThreadID: String?
    /// The reply this belongs under.
    var messageID: String?
    var title: String
    var line = ""
    var state: State
    var steps: [Step] = []
    var pull: URL?
    var startedAt: Date
    var endedAt: Date?
    /// His follow-up, once it has begun.
    var runID: String?
    /// The run with the approval this waits for. It is answered on its own card.
    var approvalRunID: String?

    var active: Bool { state == .watching || state == .checking }

    /// "12:30", then "2 h 5 min".
    static func lasted(_ interval: TimeInterval) -> String {
        guard interval >= 3600 else { return AndyFormat.minutes(interval) }
        let minutes = Int(interval) / 60
        return "\(minutes / 60) h \(minutes % 60) min"
    }

    /// How long it has been going, in whole minutes, so nothing has to tick every second.
    static func soFar(_ interval: TimeInterval) -> String {
        let minutes = max(0, Int(interval) / 60)
        if minutes < 1 { return "under a minute" }
        if minutes < 60 { return "\(minutes) min" }
        return "\(minutes / 60) h \(minutes % 60) min"
    }

    var finished: Bool { state == .done || state == .replaced }

    /// Where it stands, in the few words a line has room for.
    var status: String {
        switch state {
        case .done: return "Done"
        case .replaced: return "Replaced"
        default:
            if let step = steps.first(where: { $0.state == .failed }) ?? steps.first(where: { $0.state == .now }) { return step.label }
            return state == .ready ? "Ready" : state == .trouble ? "Needs a look" : "Watching"
        }
    }

    /// What is drawn in one place: each card waiting for a decision on its own,
    /// and the rest together.
    struct Shelf: Equatable {
        var deciding: [AndyWatch] = []
        var rest: [AndyWatch] = []
    }

    /// Cards still going that need nothing are gathered at the end once there
    /// are two of them. Cards waiting for a decision never move or fold away.
    static func shelves(
        _ placed: [String: [AndyWatch]], deciding: Set<String>, hidden: (AndyWatch) -> Bool
    ) -> [String: Shelf] {
        let waits = { (watch: AndyWatch) in deciding.contains(watch.id) }
        let shown = placed.mapValues { list in list.filter { waits($0) || !hidden($0) } }
        let going = shown.values.flatMap { $0 }.filter { !$0.finished && !waits($0) }
        let gather = going.count > 1
        var shelves: [String: Shelf] = [:]
        for (place, list) in shown {
            for watch in list {
                if waits(watch) {
                    shelves[place, default: Shelf()].deciding.append(watch)
                } else {
                    shelves[gather && !watch.finished ? "" : place, default: Shelf()].rest.append(watch)
                }
            }
        }
        for place in shelves.keys {
            shelves[place]?.deciding.sort { $0.startedAt < $1.startedAt }
            shelves[place]?.rest.sort { $0.startedAt < $1.startedAt }
        }
        return shelves
    }

    /// Where every card of one conversation goes, by message. The ones under no message, at the end, are under "".
    static func placed(_ watches: [AndyWatch], thread: String, main: Bool, messages: [AndyMessage]) -> [String: [AndyWatch]] {
        var places: [String: [AndyWatch]] = [:]
        for watch in watches.sorted(by: { $0.startedAt < $1.startedAt }) {
            let place: String
            if watch.threadID == thread {
                if let id = watch.messageID, messages.contains(where: { $0.id == id }) {
                    place = id
                } else if watch.active {
                    // He is still writing the reply it belongs to.
                    place = ""
                } else if let before = messages.last(where: { $0.at <= watch.startedAt }) {
                    place = before.id
                } else {
                    continue
                }
            } else if main, watch.parentThreadID == thread, watch.state != .replaced {
                // Work in a side thread stays in view until it needs nothing more.
                if watch.active || watch.approvalRunID != nil {
                    place = ""
                } else if let before = messages.last(where: { $0.at <= watch.endedAt ?? watch.startedAt }) {
                    place = before.id
                } else {
                    continue
                }
            } else {
                continue
            }
            // Nothing can be done about one that a newer version took over from.
            if watch.state != .replaced { places[place, default: []].append(watch) }
        }
        // One line for each pull request, however many times he has looked at it.
        var newest: [URL: AndyWatch] = [:]
        for watch in places.values.joined() {
            guard let pull = watch.pull else { continue }
            if let other = newest[pull], other.startedAt >= watch.startedAt { continue }
            newest[pull] = watch
        }
        return places.mapValues { list in
            list.filter { $0.approvalRunID != nil || $0.pull == nil || newest[$0.pull!]?.id == $0.id }
        }.filter { !$0.value.isEmpty }
    }
}

extension AndyWatch {
    init?(_ value: JSONValue) {
        guard let id = nonempty(value["id"]), let threadID = nonempty(value["threadId"]),
              let title = nonempty(value["title"]), let startedAt = AndyWire.date(value["startedAt"]) else { return nil }
        self.id = id
        self.threadID = threadID
        self.title = title
        self.startedAt = startedAt
        threadTitle = value["threadTitle"].string
        parentThreadID = nonempty(value["parentThreadId"])
        messageID = nonempty(value["messageId"])
        line = value["line"].string
        // A state from a newer server still shows its own words, without claiming that anything is moving.
        state = State(rawValue: value["state"].string) ?? .done
        steps = value["steps"].array.compactMap { step in
            guard let key = nonempty(step["key"]), let label = nonempty(step["label"]) else { return nil }
            return Step(id: key, label: label, state: Step.State(rawValue: step["state"].string) ?? .next)
        }
        if let url = URL(string: value["pull"]["url"].string), url.scheme == "https", url.host != nil { pull = url }
        endedAt = AndyWire.date(value["endedAt"])
        runID = nonempty(value["runId"])
        approvalRunID = nonempty(value["approvalRunId"])
    }
}

/// The cards that belong under one message, or at the end of the conversation when there is none.
struct AndyWatches: View {
    let thread: AndyThread
    let shelf: AndyWatch.Shelf?
    /// While he works, his own line says what is going on. Only what has to be decided stays next to it.
    var quiet = false

    var body: some View {
        if let shelf {
            ForEach(shelf.deciding) { AndyWatchCard(watch: $0, away: $0.threadID != thread.id) }
            if quiet {
                EmptyView()
            } else if shelf.rest.count > 1 {
                AndyWatchGroup(watches: shelf.rest, thread: thread.id)
            } else {
                ForEach(shelf.rest) { AndyWatchCard(watch: $0, away: $0.threadID != thread.id) }
            }
        }
    }
}

/// Several watched jobs folded into one line.
struct AndyWatchGroup: View {
    let watches: [AndyWatch]
    let thread: String
    @EnvironmentObject private var store: AndyStore
    @State private var expanded = false

    private var title: String {
        Self.title(open: watches.filter { !$0.finished }.count, finished: watches.filter(\.finished).count)
    }

    /// Only what is still open counts as watched.
    static func title(open: Int, finished: Int) -> String {
        if open == 0 { return "\(finished) finished \(finished == 1 ? "job" : "jobs")" }
        return "Watching \(open) \(open == 1 ? "job" : "jobs")" + (finished > 0 ? " · \(finished) finished" : "")
    }

    private var summary: String {
        let trouble = watches.filter { $0.state == .trouble }.count
        if trouble > 0 { return "\(trouble) \(trouble == 1 ? "needs" : "need") a look" }
        let ready = watches.filter { $0.state == .ready }.count
        return ready > 0 ? "\(ready) ready" : ""
    }

    private func hideAll() {
        for watch in watches { store.hide(watch) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button { withAnimation(AndyMotion.quick) { expanded.toggle() } } label: {
                HStack(spacing: 10) {
                    Image(systemName: "eye").font(.system(size: 12)).frame(width: 17)
                    Text(summary.isEmpty ? title : title + " · " + summary).lineLimit(1)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .font(.footnote)
                .foregroundStyle(AndyTheme.muted)
                .frame(minHeight: 34)
                .contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            .accessibilityIdentifier("andy-watch-group")
            .modifier(AndyTuck(hide: hideAll))
            if expanded {
                ForEach(watches) { AndyWatchCard(watch: $0, away: $0.threadID != thread) }
            }
        }
    }
}

/// Andy is watching, checking or done. One line until it is opened.
struct AndyWatchCard: View {
    let watch: AndyWatch
    /// Seen from the main chat, while the work is in a side thread.
    var away = false
    @EnvironmentObject private var store: AndyStore
    @State private var expanded = false

    private var approval: AndyApproval? { store.approval(for: watch) }

    var body: some View {
        if let approval {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 4) {
                    Button { withAnimation(AndyMotion.quick) { expanded.toggle() } } label: { heading(deciding: true) }
                        .buttonStyle(.plain)
                        .accessibilityHint(expanded ? "Closes the details" : "Shows the details")
                        .accessibilityIdentifier("andy-watch-\(watch.id)")
                    Button("Review") {
                        AndyHaptics.light()
                        store.review(approval)
                    }
                    .buttonStyle(AndyPill())
                    .padding(.trailing, 8)
                    .accessibilityIdentifier("andy-watch-review-\(watch.id)")
                }
                .frame(minHeight: 46)
                if expanded { details.padding(.trailing, 10).padding(.bottom, 14) }
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .andyCard(radius: 16)
            .accessibilityElement(children: .contain)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Button { withAnimation(AndyMotion.quick) { expanded.toggle() } } label: { heading(deciding: false) }
                    .buttonStyle(AndyPress())
                    .accessibilityHint(expanded ? "Closes the details" : "Shows the details")
                    .accessibilityIdentifier("andy-watch-\(watch.id)")
                if expanded { details.padding(.leading, 27).padding(.bottom, 8) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(AndyTuck(hide: { [store, watch] in store.hide(watch) }))
            .accessibilityElement(children: .contain)
        }
    }

    /// One sentence that may take a second line, so nothing on it is ever cut to dots.
    private func heading(deciding: Bool) -> some View {
        HStack(spacing: 10) {
            headMark.frame(width: 17, height: 17)
            Text(deciding || watch.finished ? watch.title : watch.title + " · " + watch.status)
                .font(deciding ? Font.callout.weight(.semibold) : Font.footnote)
                .foregroundStyle(deciding ? AndyTheme.text : AndyTheme.muted)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            if deciding { Spacer(minLength: 6) }
            Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(AndyTheme.muted)
                .rotationEffect(.degrees(expanded ? 90 : 0))
        }
        .frame(minHeight: 34)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var headMark: some View {
        switch watch.state {
        case .done: mark(.done)
        case .trouble: mark(.failed)
        case .ready: mark(.now)
        case .replaced: mark(.next)
        // A watch can run for hours, so its line holds still.
        case .watching, .checking: Circle().fill(AndyTheme.accent).frame(width: 7, height: 7)
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 12) {
            if away, !watch.threadTitle.isEmpty {
                Text(watch.threadTitle).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
            }
            if !watch.finished, !watch.steps.isEmpty {
                VStack(alignment: .leading, spacing: 9) { ForEach(watch.steps) { row($0) } }
            }
            if !watch.line.isEmpty {
                Text(watch.line)
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("andy-watch-line-\(watch.id)")
            }
            HStack(spacing: 8) {
                if away || watch.pull != nil {
                    Button(away ? "Open the thread" : "Open the pull request", action: open)
                        .buttonStyle(AndyPill(solid: false))
                        .accessibilityIdentifier("andy-watch-open-\(watch.id)")
                }
                if approval == nil {
                    Button("Hide") { withAnimation(AndyMotion.quick) { store.hide(watch) } }
                        .buttonStyle(AndyPill(solid: false))
                        .accessibilityIdentifier("andy-watch-hide-\(watch.id)")
                }
                Spacer(minLength: 0)
                time.font(.caption).foregroundStyle(AndyTheme.muted)
            }
        }
    }

    @ViewBuilder private var time: some View {
        if watch.active {
            TimelineView(.periodic(from: watch.startedAt, by: 60)) { context in
                Text(AndyWatch.soFar(context.date.timeIntervalSince(watch.startedAt))).monospacedDigit()
            }
            .accessibilityHidden(true)
        } else if let ended = watch.endedAt {
            Text("Took \(AndyWatch.lasted(ended.timeIntervalSince(watch.startedAt)))").monospacedDigit()
        }
    }

    private func row(_ step: AndyWatch.Step) -> some View {
        HStack(spacing: 11) {
            mark(step.state).frame(width: 18, height: 18)
            Text(step.label)
                .font(step.state == .now ? Font.callout.weight(.medium) : Font.callout)
                .foregroundStyle(step.state == .now || step.state == .failed ? AndyTheme.text : AndyTheme.muted)
                .opacity(step.state == .next ? 0.7 : 1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(step.label)
        .accessibilityValue(spoken(step.state))
        .accessibilityIdentifier("andy-watch-step-\(step.id)")
    }

    @ViewBuilder private func mark(_ state: AndyWatch.Step.State) -> some View {
        switch state {
        case .done:
            Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(AndyTheme.healthy)
        case .now where watch.active:
            // Turns gently, and holds still with Reduce Motion.
            AndySpinner()
        case .now:
            Circle().fill(AndyTheme.accent).frame(width: 9, height: 9)
        case .failed:
            Image(systemName: "exclamationmark.triangle").font(.system(size: 13, weight: .semibold)).foregroundStyle(AndyTheme.warning)
        case .next:
            Circle().strokeBorder(AndyTheme.border, lineWidth: 1.5).frame(width: 11, height: 11)
        }
    }

    private func spoken(_ state: AndyWatch.Step.State) -> String {
        switch state {
        case .done: return "Done"
        case .now: return "Now"
        case .next: return "Not yet"
        case .failed: return "Did not finish"
        }
    }

    private func open() {
        AndyHaptics.light()
        if away { store.openThread(watch.threadID) } else if let pull = watch.pull { AndyPresent.page(pull) }
    }
}

extension AndyWatch {
    static func samples(now: Date = Date()) -> [AndyWatch] {
        let labels = [("checks", "Checks running"), ("merge", "Merging"), ("verify", "Verifying"), ("ready", "Ready to promote")]
        func steps(at current: Int) -> [Step] {
            labels.enumerated().map { index, step in
                Step(id: step.0, label: step.1, state: index < current ? .done : index == current ? .now : .next)
            }
        }
        return [
            AndyWatch(
                id: "wch_checks", threadID: "thr_brief", threadTitle: "Morning brief", messageID: "msg_brief_2",
                title: "Watching PR #1234", line: "I'll check it and ask you to promote when it's done.", state: .watching,
                steps: steps(at: 0), pull: URL(string: "https://github.com/lakesidegamedev/example/pull/1234"),
                startedAt: now.addingTimeInterval(-260)
            ),
            AndyWatch(
                id: "wch_ready", threadID: "thr_lending", threadTitle: "Bank lending", parentThreadID: "thr_main",
                title: "PR #4321 is ready to promote", line: "I checked it. The release is waiting for your approval.", state: .ready,
                steps: steps(at: 3), pull: URL(string: "https://github.com/lakesidegamedev/example/pull/4321"),
                startedAt: now.addingTimeInterval(-1500), endedAt: now.addingTimeInterval(-240), approvalRunID: "ext_release"
            )
        ]
    }

    static func sampleThread(now: Date = Date()) -> AndyThread {
        AndyThread(id: "thr_lending", title: "Bank lending", preview: "It merged and I checked it.", updatedAt: now.addingTimeInterval(-240), parentThreadID: "thr_main")
    }
}
