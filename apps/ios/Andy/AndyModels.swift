import Foundation
import SwiftUI
import LakesideCore

enum AndyTab: String, CaseIterable, Identifiable, Hashable {
    case chat, activity, settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .chat: return "Chat"
        case .activity: return "Activity"
        case .settings: return "You"
        }
    }

    var symbol: String {
        switch self {
        case .chat: return "bubble.left.and.bubble.right.fill"
        case .activity: return "waveform.path.ecg"
        case .settings: return "person.crop.circle"
        }
    }
}

enum AndyMessageRole: Equatable {
    case owner, andy
}

enum AndyMessageStatus: Equatable {
    case streaming, final, cancelled, failed
}

struct AndyMessage: Identifiable, Equatable {
    let id: String
    let role: AndyMessageRole
    var text: String
    var at: Date
    var status: AndyMessageStatus
    var runID: String?
}

struct AndyThread: Identifiable, Equatable {
    let id: String
    var title: String
    var preview: String
    var updatedAt: Date
    var archived = false
    var pendingApprovalCount = 0
    var activeRunID: String?
}

enum AndyStepState: Equatable {
    case pending, running, done, failed, stopped

    var symbol: String {
        switch self {
        case .pending: return "circle"
        case .running: return "circle.dotted"
        case .done: return "checkmark.circle.fill"
        case .failed: return "exclamationmark.circle.fill"
        case .stopped: return "minus.circle.fill"
        }
    }

    var color: Color {
        switch self {
        case .pending: return AndyTheme.muted
        case .running: return AndyTheme.accent
        case .done: return AndyTheme.healthy
        case .failed: return AndyTheme.danger
        case .stopped: return AndyTheme.muted
        }
    }
}

struct AndyProgressStep: Identifiable, Equatable {
    let id: String
    var label: String
    var state: AndyStepState
    var at: Date
}

enum AndyRunStatus: String, Equatable {
    case queued, running, waiting, stopping, done, failed, cancelled

    var title: String {
        switch self {
        case .queued: return "Queued"
        case .running: return "Running"
        case .waiting: return "Waiting on you"
        case .stopping: return "Stopping"
        case .done: return "Done"
        case .failed: return "Failed"
        case .cancelled: return "Stopped"
        }
    }

    var color: Color {
        switch self {
        case .queued: return AndyTheme.muted
        case .running: return AndyTheme.accent
        case .waiting: return AndyTheme.warning
        case .stopping: return AndyTheme.warning
        case .done: return AndyTheme.healthy
        case .failed: return AndyTheme.danger
        case .cancelled: return AndyTheme.muted
        }
    }

    var symbol: String {
        switch self {
        case .queued: return "clock"
        case .running: return "gearshape.2.fill"
        case .waiting: return "hand.raised.fill"
        case .stopping: return "stop.circle"
        case .done: return "checkmark.circle.fill"
        case .failed: return "xmark.octagon.fill"
        case .cancelled: return "minus.circle.fill"
        }
    }

    var isActive: Bool {
        self == .queued || self == .running || self == .waiting || self == .stopping
    }
}

enum AndyApprovalStyle: Equatable {
    case primary, destructive, neutral
}

struct AndyApprovalChoice: Identifiable, Equatable {
    let id: String
    var label: String
    var style: AndyApprovalStyle
    var requiresUnlock: Bool
}

enum AndyApprovalStatus: String, Equatable {
    case pending, approved, rejected, expired, withdrawn

    var title: String {
        switch self {
        case .pending: return "Waiting on you"
        case .approved: return "Approved"
        case .rejected: return "Rejected"
        case .expired: return "Expired"
        case .withdrawn: return "Withdrawn"
        }
    }

    var color: Color {
        switch self {
        case .pending: return AndyTheme.warning
        case .approved: return AndyTheme.healthy
        case .rejected: return AndyTheme.danger
        case .expired, .withdrawn: return AndyTheme.muted
        }
    }
}

struct AndyApproval: Identifiable, Equatable {
    let id: String
    let runID: String
    let threadID: String
    var revision: Int
    var title: String
    var summary: String
    var targetLabel: String?
    var choices: [AndyApprovalChoice]
    var status: AndyApprovalStatus
    var createdAt: Date
    var expiresAt: Date?
}

struct AndyRun: Identifiable, Equatable {
    let id: String
    let threadID: String
    var threadTitle: String
    var status: AndyRunStatus
    var title: String
    var startedAt: Date
    var updatedAt: Date
    var endedAt: Date?
    var resultMessageID: String?
    var errorMessage: String?
    var progress: [AndyProgressStep]
    var approval: AndyApproval?
}

struct AndyConnection: Equatable {
    var serverName: String
    var host: String
    var deviceName: String
    var apiVersion: Int
    var isPreview: Bool
}

enum AndyActivityFilter: String, CaseIterable, Identifiable, Hashable {
    case all, needsYou, running, done

    var id: String { rawValue }

    var title: String {
        switch self {
        case .all: return "All"
        case .needsYou: return "Needs you"
        case .running: return "Running"
        case .done: return "Finished"
        }
    }
}

enum AndyFormat {
    static func time(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }

    static func relative(_ date: Date, now: Date = Date()) -> String {
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 45 { return "now" }
        if seconds < 3600 { return "\(max(1, Int(seconds / 60)))m ago" }
        if seconds < 86_400 { return "\(Int(seconds / 3600))h ago" }
        return "\(Int(seconds / 86_400))d ago"
    }

    static func minutes(_ interval: TimeInterval) -> String {
        let total = max(0, Int(interval))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}
