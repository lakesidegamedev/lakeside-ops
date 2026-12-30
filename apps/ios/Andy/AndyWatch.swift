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
            places[place, default: []].append(watch)
        }
        return places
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
    var message = ""
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        ForEach(mine) { AndyWatchCard(watch: $0, away: $0.threadID != thread.id) }
    }

    private var mine: [AndyWatch] {
        guard !store.watches.isEmpty else { return [] }
        let shown = AndyTranscript.shown(store.messages[thread.id] ?? [])
        return AndyWatch.placed(store.watches, thread: thread.id, main: thread.main, messages: shown)[message] ?? []
    }
}

/// Andy is watching, checking or done, and what happens next.
struct AndyWatchCard: View {
    let watch: AndyWatch
    /// Seen from the main chat, while the work is in a side thread.
    var away = false
    @EnvironmentObject private var store: AndyStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var approval: AndyApproval? {
        guard let id = watch.approvalRunID, let approval = store.runs.first(where: { $0.id == id })?.approval,
              approval.status == .pending else { return nil }
        return approval
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Button(action: open) { heading }
                .buttonStyle(.plain)
                .disabled(!away && watch.pull == nil)
                .accessibilityHint(away ? "Opens the thread" : "Opens the pull request")
                .accessibilityIdentifier("andy-watch-\(watch.id)")
            if watch.state != .done, watch.state != .replaced, !watch.steps.isEmpty {
                VStack(alignment: .leading, spacing: 9) { ForEach(watch.steps) { row($0) } }
            }
            if !watch.line.isEmpty {
                Text(watch.line)
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .contentTransition(.opacity)
                    .accessibilityIdentifier("andy-watch-line-\(watch.id)")
            }
            if let approval {
                Button("Review") {
                    AndyHaptics.light()
                    store.review(approval)
                }
                .buttonStyle(AndyPill())
                .accessibilityIdentifier("andy-watch-review-\(watch.id)")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 22)
        .animation(reduceMotion ? nil : .smooth(duration: 0.35), value: watch)
        .accessibilityElement(children: .contain)
    }

    private var heading: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(watch.title).font(.callout.weight(.semibold)).multilineTextAlignment(.leading)
                if away, !watch.threadTitle.isEmpty {
                    Text(watch.threadTitle).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            time.font(.footnote).foregroundStyle(AndyTheme.muted)
            if away {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(AndyTheme.muted)
            }
        }
        .contentShape(Rectangle())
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
