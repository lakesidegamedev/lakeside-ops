import Foundation
import SwiftUI
import UIKit
import LakesideCore

/// Screens that open over the conversation.
enum AndyPanel: String, Identifiable, Hashable {
    case threads, desktop, activity, settings, alerts, review

    var id: String { rawValue }
}

/// What the connected server can do. Anything missing is hidden, not broken.
struct AndyCapabilities: Equatable {
    var speech = false
    var fullAccess = false
    var attachments = false
    var steer = false
    var dashboard = false
    var playerMessages = false
    var mainChat = false
    var watches = false
    var search = false
    var board = false
    var chat = true
    /// The studio's own controls. Other people's apps have none of them.
    var commands = false
    var models = false
    var desktop = false
    var goals = false
    var fork = false
    /// The server keeps which chats are on top, so every device shows the same ones.
    var threadOrder = false
    /// The main chat knows everything he works on and what waits for an answer.
    var desk = false
    /// The server can reach this phone while the app is closed.
    var push = false

    static let everything = AndyCapabilities(speech: true, fullAccess: true, attachments: true, steer: true, dashboard: true, playerMessages: true, watches: true, search: true, board: true, commands: true, models: true, desktop: true, goals: true, fork: true)
}

/// A photo waiting in the composer. It uploads as soon as it is picked.
struct AndyAttachment: Identifiable, Equatable {
    let id: UUID
    var preview: UIImage
    var mediaID: String?
    var failed = false

    static func == (left: AndyAttachment, right: AndyAttachment) -> Bool {
        left.id == right.id && left.mediaID == right.mediaID && left.failed == right.failed
    }
}

/// Choices made before a conversation exists, applied when it is created.
struct AndyThreadOptions: Equatable {
    var model: String?
    /// Nil lets Andy decide.
    var effort: AndyEffort?
    var fullAccess = false
}

struct AndyDesktopSession: Equatable {
    let url: URL
    let expiresAt: Date?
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
    /// Everyone and everything from the game that the text mentions.
    var names: [AndyName] = []
    /// Written here and not yet with Andy.
    var waiting = false
}

struct AndySubgoal: Identifiable, Equatable {
    let id: String
    var text: String
    var done: Bool
}

enum AndyGoalStatus: String, Equatable {
    case active, paused, done, cancelled

    var title: String {
        switch self {
        case .active: return "Active"
        case .paused: return "Paused"
        case .done: return "Done"
        case .cancelled: return "Cleared"
        }
    }

    var color: Color {
        switch self {
        case .active: return AndyTheme.accent
        case .paused: return AndyTheme.warning
        case .done: return AndyTheme.healthy
        case .cancelled: return AndyTheme.muted
        }
    }
}

struct AndyGoal: Equatable {
    let threadID: String
    var objective: String
    var status: AndyGoalStatus
    var turnsUsed: Int
    var maxTurns: Int
    var subgoals: [AndySubgoal]
    var lastSummary: String
    var updatedAt: Date
}

struct AndySlashCommand: Identifiable, Equatable {
    let name: String
    let category: String
    let icon: String
    let description: String
    let usage: String
    let argHint: String
    let instant: Bool
    let worksWhileBusy: Bool
    let choices: [String]

    var id: String { name }

    static let builtIn: [AndySlashCommand] = [
        AndySlashCommand(name: "goal", category: "Modes", icon: "target", description: "Start or control autonomous multi-turn Goal Mode", usage: "/goal <objective | status | pause | resume | clear>", argHint: "objective or status / pause / resume / clear", instant: false, worksWhileBusy: true, choices: ["status", "pause", "resume", "clear"]),
        AndySlashCommand(name: "subgoal", category: "Modes", icon: "checklist", description: "Add, complete, or remove criteria on the active goal", usage: "/subgoal <criterion | done N | remove N | clear>", argHint: "criterion, done N, remove N, or clear", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "plan", category: "Modes", icon: "map", description: "Plan changes in read-only mode without editing anything", usage: "/plan [task]", argHint: "what to plan (optional)", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "review", category: "Modes", icon: "checkmark.shield", description: "Independent critical review of the work discussed", usage: "/review [focus]", argHint: "optional review focus", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "refine", category: "Modes", icon: "sparkles", description: "Save lessons from this conversation to memory or skills", usage: "/refine [focus]", argHint: "optional focus", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "learn", category: "Modes", icon: "book.closed", description: "Learn a reusable skill from a topic, URL, or this chat", usage: "/learn [topic]", argHint: "what to learn (optional)", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "steer", category: "Run", icon: "arrow.triangle.turn.up.right.diamond", description: "Inject live guidance into Andy's active run without stopping", usage: "/steer <guidance>", argHint: "guidance for the running turn", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "stop", category: "Run", icon: "stop.circle", description: "Stop the current run (and pause active Goal Mode)", usage: "/stop", argHint: "", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "retry", category: "Run", icon: "arrow.clockwise", description: "Re-run your last message in this conversation", usage: "/retry", argHint: "", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "continue", category: "Run", icon: "play.fill", description: "Pick up where Andy left off", usage: "/continue", argHint: "", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "thread", category: "Threads", icon: "arrow.triangle.branch", description: "Open a linked sub-thread for a parallel issue", usage: "/thread <issue title>", argHint: "issue or task title", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "fork", category: "Threads", icon: "point.3.filled.connected.trianglepath.dotted", description: "Branch this conversation with full history into a sub-thread", usage: "/fork [title]", argHint: "optional branch title", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "new", category: "Threads", icon: "square.and.pencil", description: "Start a fresh conversation", usage: "/new [title]", argHint: "optional title", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "title", category: "Threads", icon: "pencil", description: "Rename this conversation", usage: "/title <name>", argHint: "new title", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "undo", category: "Threads", icon: "arrow.uturn.backward", description: "Remove the last exchange from this conversation", usage: "/undo", argHint: "", instant: true, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "archive", category: "Threads", icon: "archivebox", description: "Archive this conversation", usage: "/archive", argHint: "", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "model", category: "Session", icon: "cpu", description: "View or switch Andy's model for this thread", usage: "/model [provider/model | reset]", argHint: "model name or reset", instant: true, worksWhileBusy: true, choices: ["ollama-cloud/deepseek-v4-pro:0813", "opencode-go/gpt-6-luna", "opencode-go/claude-haiku-5-5", "reset"]),
        AndySlashCommand(name: "reasoning", category: "Session", icon: "brain.head.profile", description: "Show or change reasoning effort for this thread", usage: "/reasoning [none|low|medium|high|xhigh|max|reset]", argHint: "effort level or reset", instant: true, worksWhileBusy: true, choices: ["low", "medium", "high", "xhigh", "max", "none", "reset"]),
        AndySlashCommand(name: "status", category: "Session", icon: "gauge.with.dots.needle.67percent", description: "Show model, reasoning, goal, token count, and studio state", usage: "/status", argHint: "", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "usage", category: "Session", icon: "chart.bar", description: "Show session token breakdown and configured models", usage: "/usage", argHint: "", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "jobs", category: "Studio", icon: "clock.arrow.2.circlepath", description: "List Andy's live scheduled background jobs", usage: "/jobs", argHint: "", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "tools", category: "Studio", icon: "wrench.and.screwdriver", description: "List enabled toolsets and capabilities on Andy", usage: "/tools", argHint: "", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "tickets", category: "Studio", icon: "ticket", description: "Summarize open support tickets and escalations", usage: "/tickets [filter]", argHint: "optional filter", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "deploy", category: "Studio", icon: "shippingbox", description: "Check open PRs, release readiness, and pending approvals", usage: "/deploy [focus]", argHint: "optional focus", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "sentry", category: "Studio", icon: "exclamationmark.triangle", description: "Check recent Sentry production errors and regressions", usage: "/sentry [window]", argHint: "e.g. 2h or 24h", instant: false, worksWhileBusy: false, choices: ["2h", "24h", "7d"]),
        AndySlashCommand(name: "desktop", category: "Desktop", icon: "display", description: "Open the live desktop, or open a URL and screenshot it", usage: "/desktop [url]", argHint: "optional URL to open", instant: true, worksWhileBusy: true, choices: []),
        AndySlashCommand(name: "screenshot", category: "Desktop", icon: "camera.viewfinder", description: "Capture a fresh screenshot of Andy's live desktop in chat", usage: "/screenshot", argHint: "", instant: false, worksWhileBusy: false, choices: []),
        AndySlashCommand(name: "help", category: "Session", icon: "questionmark.circle", description: "Show all available Andy slash commands", usage: "/help", argHint: "", instant: true, worksWhileBusy: true, choices: []),
    ]
}

struct AndyThread: Identifiable, Equatable {
    let id: String
    var title: String
    var preview: String
    var updatedAt: Date
    var archived = false
    var pendingApprovalCount = 0
    var activeRunID: String? = nil
    var parentThreadID: String? = nil
    var childThreadCount: Int = 0
    var model: String? = nil
    var provider: String? = nil
    var reasoningEffort: String? = nil
    var goal: AndyGoal? = nil
    var fullAccess = false
    /// Nil lets Andy decide for each message.
    var effort: AndyEffort? = nil
    /// The one chat that always stays.
    var main = false
    /// The offer this side thread was started from.
    var card: String? = nil
    /// How the work in a side thread stands: working, waiting, done or failed.
    var job: String? = nil
    /// Its place among the pinned chats.
    var pinned: Int? = nil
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

/// Finished steps as the owner reads them: repeats in a row become one line.
struct AndyStepRow: Identifiable, Equatable {
    let id: String
    let text: String
    let state: AndyStepState
    var count = 1
    /// Set when this is something he said along the way, not a step.
    var said: [AndyName]?

    static func rows(_ steps: [AndyProgressStep]) -> [AndyStepRow] {
        var rows: [AndyStepRow] = []
        for step in steps {
            if let said = step.said {
                rows.append(AndyStepRow(id: step.id, text: step.label, state: .done, said: said))
                continue
            }
            guard step.state != .running && step.state != .pending && !AndyStepWords.isFiller(step.label) else { continue }
            let text = AndyStepWords.finished(step.label, failed: step.state == .failed)
            if let last = rows.last, last.said == nil, last.text == text, last.state == step.state {
                rows[rows.count - 1].count += 1
            } else {
                rows.append(AndyStepRow(id: step.id, text: text, state: step.state))
            }
        }
        return rows
    }
}

/// The work as the owner reads it: something he said, then the steps he took after it.
struct AndyStepPart: Identifiable, Equatable {
    let id: String
    var words: AndyStepRow?
    var steps: [AndyStepRow]

    static func parts(_ rows: [AndyStepRow]) -> [AndyStepPart] {
        var parts: [AndyStepPart] = []
        for row in rows {
            if row.said != nil {
                parts.append(AndyStepPart(id: row.id, words: row, steps: []))
            } else if parts.isEmpty {
                parts.append(AndyStepPart(id: "start", words: nil, steps: [row]))
            } else {
                parts[parts.count - 1].steps.append(row)
            }
        }
        return parts
    }
}

struct AndyProgressStep: Identifiable, Equatable {
    let id: String
    var label: String
    var state: AndyStepState
    var at: Date
    /// The names in it, when this is something he said along the way.
    var said: [AndyName]?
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
        case .running: return "circle.dotted"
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
    /// A question with answers of its own, as opposed to one step that is allowed or not.
    var question = false
    /// The answer that was given, in words.
    var answer = ""

    var targetURL: URL? {
        guard let raw = targetLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        if raw.lowercased().hasPrefix("https://"), let url = URL(string: raw), url.host != nil {
            return url
        }
        let parts = raw.split(separator: "#")
        guard parts.count == 2, let number = Int(String(parts[1])), number > 0 else { return nil }
        let repo = String(parts[0])
        guard repo.contains("/"), !repo.contains(" "), let url = URL(string: "https://github.com/\(repo)/pull/\(number)") else { return nil }
        return url
    }

    var smart: AndyApprovalPresentation {
        if question {
            return AndyApprovalPresentation(
                kindLabel: "Question", icon: "questionmark", headline: title.trimmingCharacters(in: .whitespacesAndNewlines), primaryActionLabel: "Yes",
                safetyLine: "Andy carries out the answer you pick. Anything live still asks for its own approval."
            )
        }
        let haystack = [title, summary, targetLabel ?? ""].joined(separator: " ").lowercased()
        let kindLabel: String
        let icon: String
        let actionLabel: String
        let safetyLine: String
        if ["merge", "pull request", "pr #", "promote", "release", "development -> main"].contains(where: { haystack.contains($0) }) {
            kindLabel = "Release"
            icon = "arrow.triangle.pull"
            actionLabel = haystack.contains("merge") ? "Approve merge" : "Approve release"
            safetyLine = "Approves only this exact revision. Live rollout and verification are tracked separately."
        } else if ["heal", "repair", "refund", "compensation", "balance", "record", "database"].contains(where: { haystack.contains($0) }) {
            kindLabel = "Live repair"
            icon = "cross.case.fill"
            actionLabel = "Approve repair"
            safetyLine = "Applies only the exact repair and records shown here. Nothing else changes."
        } else if ["message", "reply", "post", "discord", "ticket"].contains(where: { haystack.contains($0) }) {
            kindLabel = "Message"
            icon = "bubble.left.fill"
            actionLabel = "Approve message"
            safetyLine = "Posts only this exact message to the stated destination."
        } else if ["security", "access", "permission", "role", "moderation", "ban"].contains(where: { haystack.contains($0) }) {
            kindLabel = "Access"
            icon = "lock.shield.fill"
            actionLabel = "Approve access"
            safetyLine = "Grants only this exact access or action. Other permissions are unchanged."
        } else if ["deploy", "restart", "rollback", "worker", "service"].contains(where: { haystack.contains($0) }) {
            kindLabel = "Deployment"
            icon = "shippingbox.fill"
            actionLabel = "Approve deploy"
            safetyLine = "Runs only this exact deployment step. Health checks continue afterwards."
        } else {
            kindLabel = "Approval"
            icon = "checkmark.seal.fill"
            actionLabel = "Approve"
            safetyLine = "Approves only the exact action Andy already offered. It cannot start a new action."
        }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let headline: String
        if trimmed.isEmpty || trimmed.caseInsensitiveCompare("Approval needed") == .orderedSame {
            headline = kindLabel == "Approval" ? "Confirm this action" : "Approve this \(kindLabel.lowercased())?"
        } else {
            headline = trimmed
        }
        return AndyApprovalPresentation(
            kindLabel: kindLabel,
            icon: icon,
            headline: headline,
            primaryActionLabel: actionLabel,
            safetyLine: safetyLine
        )
    }
}

struct AndyApprovalPresentation: Equatable {
    let kindLabel: String
    let icon: String
    let headline: String
    let primaryActionLabel: String
    let safetyLine: String
}

enum AndyAlertSeverity: String, Equatable {
    case info, warning, critical

    init(wire: String) {
        switch wire.lowercased() {
        case "critical": self = .critical
        case "info": self = .info
        default: self = .warning
        }
    }

    var title: String {
        switch self {
        case .info: return "Info"
        case .warning: return "Warning"
        case .critical: return "Critical"
        }
    }

    var symbol: String {
        switch self {
        case .info: return "info.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .critical: return "exclamationmark.octagon.fill"
        }
    }

    var color: Color {
        switch self {
        case .info: return AndyTheme.accent
        case .warning: return AndyTheme.warning
        case .critical: return AndyTheme.danger
        }
    }
}

struct AndyAlert: Identifiable, Equatable {
    let id: String
    var kind: String
    var severity: AndyAlertSeverity
    var title: String
    var summary: String
    var targetLabel: String?
    var targetURL: URL?
    var actionLabel: String?
    var actionURL: URL?
    var prompt: String?
    var source: String?
    var createdAt: Date
    var updatedAt: Date
    var dismissedAt: Date?

    var kindTitle: String {
        switch kind.lowercased() {
        case "sentry": return "Sentry"
        case "deploy", "console": return "Deployment"
        case "turn": return "Turn health"
        case "promote": return "Release"
        case "quota", "ollama": return "Quota"
        case "incident": return "Production"
        default: return kind.isEmpty ? "Alert" : kind.capitalized
        }
    }
}

struct AndyRun: Identifiable, Equatable {
    let id: String
    var threadID: String
    var threadTitle: String
    var status: AndyRunStatus
    var title: String
    var startedAt: Date
    var updatedAt: Date
    var endedAt: Date? = nil
    var resultMessageID: String? = nil
    var errorMessage: String? = nil
    var progress: [AndyProgressStep]
    var approval: AndyApproval? = nil
    var route: AndyRoute? = nil
    /// One plain sentence on what Andy is doing right now, renewed as he works.
    var note: String? = nil

    mutating func end(_ how: AndyRunStatus, at now: Date) {
        status = how
        endedAt = now
        updatedAt = now
        if approval?.status == .pending { approval?.status = .withdrawn }
    }

    /// How wild his orb is: full while he thinks, mild while a tool runs, calm otherwise.
    var storm: Double {
        guard status == .queued || status == .running else { return 0 }
        return progress.contains { $0.state == .running && !AndyStepWords.isFiller($0.label) } ? 0.3 : 1
    }

    /// What to show while he works.
    var doing: String {
        if status == .stopping { return "Stopping…" }
        return note ?? progress.last { $0.state == .running && !AndyStepWords.isFiller($0.label) }.map { $0.label + "…" } ?? "Reading your message…"
    }
}

struct AndyConnection: Equatable {
    var serverName: String
    var host: String
    var deviceName: String
    var apiVersion: Int
    var isPreview: Bool
    var alertsEnabled: Bool = true
    var capabilities = AndyCapabilities()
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
    /// "ollama-cloud/deepseek-v4.1-flash:1214" reads as "deepseek-v4.1-flash".
    static func model(_ name: String) -> String {
        let last = name.split(separator: "/").last.map(String.init) ?? name
        return last.split(separator: ":").first.map(String.init) ?? last
    }

    static func time(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }

    /// A moment on the reader's own clock, with its day as soon as that is not today.
    static func stamp(_ date: Date, now: Date = Date()) -> String {
        let calendar = Calendar.current
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        let clock = Self.time(date)
        switch days {
        case 0: return clock
        case -1: return "Yesterday " + clock
        case 1: return "Tomorrow " + clock
        case -6 ... -2: return date.formatted(.dateTime.weekday(.abbreviated)) + " " + clock
        default:
            let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            return date.formatted(sameYear ? .dateTime.month(.abbreviated).day() : .dateTime.month(.abbreviated).day().year()) + ", " + clock
        }
    }

    static func minutes(_ interval: TimeInterval) -> String {
        let total = max(0, Int(interval))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}
