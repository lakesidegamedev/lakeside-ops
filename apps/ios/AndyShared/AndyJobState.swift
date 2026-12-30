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

struct AndyJobState: Codable, Hashable {
    var phase: AndyJobPhase
    var title: String
    /// What he is doing, what he asks, or how it ended.
    var line: String
    /// Seconds since 1970. When the phone last heard about this job.
    var heardAt: Double
    /// Set once the work is over, so the clock stands still.
    var endedAt: Double?

    /// The same thing to look at, whenever it was heard.
    func looks(like other: AndyJobState) -> Bool {
        phase == other.phase && title == other.title && line == other.line && endedAt == other.endedAt
    }
}
