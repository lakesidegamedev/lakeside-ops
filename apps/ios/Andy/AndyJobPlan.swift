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
        return (kept + fresh.prefix(room)).map { run in
            AndyJobCard(runID: run.id, threadID: run.threadID, startedAt: min(run.startedAt, now), state: state(run, now: now, title: title(run), reply: reply(run)))
        }
    }

    static func state(_ run: AndyRun, now: Date, title: String, reply: String?) -> AndyJobState {
        var state = AndyJobState(phase: .working, title: short(title, 60), line: "", heardAt: now.timeIntervalSince1970)
        switch run.status {
        case .queued, .running, .stopping:
            state.line = short(run.doing, 140)
        case .waiting:
            state.phase = .waiting
            state.line = short(run.approval?.smart.headline ?? "", 140)
        case .done, .failed, .cancelled:
            state.endedAt = (run.endedAt ?? run.updatedAt).timeIntervalSince1970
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

    /// A reply that ends with choices is waiting for one of them.
    static func question(in reply: String?) -> String? {
        guard let reply else { return nil }
        for case .choice(let choice) in AndyBlockParser.parse(reply).reversed() { return choice.question }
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
