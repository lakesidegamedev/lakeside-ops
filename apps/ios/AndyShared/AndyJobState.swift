import Foundation

/// How a job stands, for the Lock Screen and the Dynamic Island.
enum AndyJobPhase: String, Codable, Hashable {
    case working, waiting, done, failed, stopped

    var words: String {
        switch self {
        case .working: return "Working"
        case .waiting: return "Needs your answer"
        case .done: return "Done"
        case .failed: return "Did not finish"
        case .stopped: return "Stopped"
        }
    }

    var symbol: String {
        switch self {
        case .working: return "ellipsis"
        case .waiting: return "hand.raised.fill"
        case .done: return "checkmark"
        case .failed: return "exclamationmark"
        case .stopped: return "stop.fill"
        }
    }
}

/// What kind of studio job this Live Activity tracks.
enum AndyJobKind: String, Codable, Hashable {
    case work, build, ticket, release, turn

    var label: String {
        switch self {
        case .work: return "Task"
        case .build: return "Build"
        case .ticket: return "Ticket"
        case .release: return "Release"
        case .turn: return "Turn"
        }
    }

    var symbol: String {
        switch self {
        case .work: return "sparkles"
        case .build: return "hammer.fill"
        case .ticket: return "ticket.fill"
        case .release: return "shippingbox.fill"
        case .turn: return "arrow.triangle.2.circlepath"
        }
    }
}

struct AndyJobState: Codable, Hashable {
    var phase: AndyJobPhase
    var title: String
    /// What he is doing, what he asks, or how it ended.
    var line: String
    /// Seconds since 1970. When the phone last heard about this job.
    var heardAt: Double
    /// Set once the work is over, so the clock stands still.
    var endedAt: Double?
    /// Optional rich fields for 3.4+; missing fields decode as nil.
    var kind: AndyJobKind? = nil
    var step: Int? = nil
    var totalSteps: Int? = nil
    var otherActive: Int? = nil

    var effectiveKind: AndyJobKind { kind ?? .work }

    var progressFraction: Double? {
        if phase == .done { return 1 }
        guard let step, let totalSteps, totalSteps >= 2 else { return nil }
        return min(1, max(0, Double(step) / Double(totalSteps)))
    }

    /// The same thing to look at, whenever it was heard.
    func looks(like other: AndyJobState) -> Bool {
        phase == other.phase
            && title == other.title
            && line == other.line
            && endedAt == other.endedAt
            && kind == other.kind
            && step == other.step
            && totalSteps == other.totalSteps
            && otherActive == other.otherActive
    }
}
