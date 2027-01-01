import Foundation

/// One job as the Lock Screen should show it.
struct AndyJobCard: Equatable {
    let runID: String
    let threadID: String
    let startedAt: Date
    let state: AndyJobState

    var over: Bool { state.endedAt != nil }
}

/// Decides which jobs belong on the Lock Screen. A quick answer never does.
enum AndyJobPlan {
    /// How long he works before a job counts as real.
    static let real: TimeInterval = 6
    /// Leaving the app right after asking is a good sign the owner will not sit and watch.
    static let leaving: TimeInterval = 2
    static let limit = 2

    static func cards(
        runs: [AndyRun], showing: Set<String>, now: Date = Date(), leavingApp: Bool = false,
        title: (AndyRun) -> String, reply: (AndyRun) -> String?
    ) -> [AndyJobCard] {
        let ours = runs.filter { !$0.id.hasPrefix("run_pending_") && !$0.id.hasPrefix("ext") }
        let kept = ours.filter { showing.contains($0.id) }
        let fresh = ours
            .filter { !showing.contains($0.id) && $0.status.isActive && $0.status != .stopping }
            .filter { now.timeIntervalSince($0.startedAt) >= (leavingApp ? leaving : real) }
            .sorted { ($0.status == .waiting ? 1 : 0, $0.startedAt) > ($1.status == .waiting ? 1 : 0, $1.startedAt) }
        let room = max(0, limit - kept.filter { $0.status.isActive }.count)
        let activeTotal = ours.filter { $0.status.isActive && $0.status != .stopping }.count
        return (kept + fresh.prefix(room)).map { run in
            let otherActive = run.status.isActive ? max(0, activeTotal - 1) : 0
            return AndyJobCard(
                runID: run.id,
                threadID: run.threadID,
                startedAt: min(run.startedAt, now),
                state: state(run, now: now, title: title(run), reply: reply(run), otherActive: otherActive)
            )
        }
    }

    /// He started again in the same chat, so how this one ended is not how the work stands.
    static func goesOn(_ card: AndyJobCard, runs: [AndyRun]) -> Bool {
        runs.contains { $0.threadID == card.threadID && $0.id != card.runID && $0.startedAt > card.startedAt }
    }

    static func state(_ run: AndyRun, now: Date, title: String, reply: String?, otherActive: Int = 0) -> AndyJobState {
        let cleanedTitle = short(title, 60)
        var state = AndyJobState(
            phase: .working,
            title: cleanedTitle,
            line: "",
            heardAt: now.timeIntervalSince1970,
            kind: kind(title: cleanedTitle, doing: run.doing),
            otherActive: otherActive > 0 ? otherActive : nil
        )
        switch run.status {
        case .queued, .running, .stopping:
            state.line = short(run.doing, 140)
        case .waiting:
            state.phase = .waiting
            state.line = short(run.approval?.smart.headline ?? "", 140)
        case .done, .failed, .cancelled:
            state.endedAt = (run.endedAt ?? run.updatedAt).timeIntervalSince1970
            state.otherActive = nil
            if run.status == .cancelled {
                state.phase = .stopped
            } else if run.status == .failed {
                state.phase = .failed
                state.line = short(run.errorMessage ?? "", 140)
            } else if let question = question(in: reply) {
                state.phase = .waiting
                state.line = short(question, 140)
            } else {
                state.phase = .done
                state.line = short(reply.map(verdict) ?? "", 140)
            }
        }
        return state
    }

    /// Detects the broad job type so the Lock Screen and Island can show a clear icon.
    static func kind(title: String, doing: String) -> AndyJobKind {
        let words = Set((title + " " + doing).lowercased().split { !$0.isLetter && !$0.isNumber }.map { $0.count > 3 && $0.hasSuffix("s") ? $0.dropLast() : $0 })
        let kinds: [(AndyJobKind, Set<Substring>)] = [
            (.release, ["release", "deploy", "promote", "testflight"]),
            (.ticket, ["ticket", "support"]),
            (.turn, ["turn", "worker", "heartbeat"]),
            (.build, ["build", "pr", "ci", "check", "test", "merge", "fix"]),
        ]
        for (kind, names) in kinds where !names.isDisjoint(with: words) { return kind }
        return .work
    }

    /// A reply that ends with choices is waiting for one of them.
    static func question(in reply: String?) -> String? {
        guard let reply else { return nil }
        for case .choice(let choice) in AndyBlockParser.parse(reply).reversed() { return choice.headline }
        return nil
    }

    /// The first thing he says, which is how it ended.
    static func verdict(_ reply: String) -> String {
        for block in AndyBlockParser.parse(reply) {
            switch block {
            case .paragraph(let text), .item(_, let text, _), .quote(let text): return AndyText.bare(text)
            default: continue
            }
        }
        return ""
    }

    static func short(_ text: String, _ limit: Int) -> String {
        let line = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard line.count > limit else { return line }
        let cut = line.prefix(limit)
        return (cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? String(cut)) + "…"
    }
}
