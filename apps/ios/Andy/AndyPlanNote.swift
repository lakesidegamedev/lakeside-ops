import SwiftUI

/// How many requests a day somebody has, and how many are gone.
struct AndyAllowance: Equatable {
    let limit: Int
    var used: Int
}

/// A plan that is nearly used up, in one short line. Andy carries on with other models, so it never asks for anything.
struct AndyPlanNote: Equatable {
    let id: String
    let text: String

    static func isQuota(_ alert: AndyAlert) -> Bool { ["quota", "ollama"].contains(alert.kind.lowercased()) }

    /// Several alerts about the same plan become one line, and the line says when the plan starts over if any of them knows.
    static func from(_ alerts: [AndyAlert], now: Date = Date()) -> AndyPlanNote? {
        var plans: [String: Date?] = [:]
        for alert in alerts where isQuota(alert) {
            let name = plan(alert.title)
            let reset = resets(alert.summary).flatMap { $0 > now ? $0 : nil }
            plans[name] = reset ?? plans[name] ?? nil
        }
        guard !plans.isEmpty else { return nil }
        let names = plans.keys.sorted()
        var text = ListFormatter.localizedString(byJoining: names) + (names.count == 1 ? " is" : " are") + " nearly used up"
        if names.count == 1, let reset = plans[names[0]] ?? nil {
            text += " until " + reset.formatted(.dateTime.weekday(.abbreviated).hour())
        }
        let id = names.map { name in name + "@" + ((plans[name] ?? nil).map { String(Int($0.timeIntervalSince1970) / 86_400) } ?? "") }
        return AndyPlanNote(id: id.joined(separator: ","), text: text + ". Andy is using other models.")
    }

    /// Somebody with a number of requests a day hears about it when three are left, not before.
    static func left(limit: Int, used: Int) -> String? {
        let left = max(0, limit - used)
        guard limit > 0, left <= 3, limit > 3 || left == 0 else { return nil }
        return left == 0 ? "That was your last request for today." : left == 1 ? "1 request left today" : "\(left) requests left today"
    }

    private static func plan(_ title: String) -> String {
        let known = [("opencode", "OpenCode"), ("ollama", "Ollama"), ("claude", "Claude"), ("anthropic", "Claude"), ("codex", "Codex"), ("openai", "Codex"), ("gemini", "Gemini"), ("google", "Gemini"), ("cursor", "Cursor")]
        let low = title.lowercased()
        return known.first { low.contains($0.0) }?.1 ?? "One plan"
    }

    /// The first time in the words, written the way Discord does: <t:1799020800:R>.
    private static func resets(_ text: String) -> Date? {
        guard let mark = text.range(of: "<t:") else { return nil }
        return TimeInterval(text[mark.upperBound...].prefix { $0.isNumber }).map { Date(timeIntervalSince1970: $0) }
    }
}

struct AndyPlanLine: View {
    let text: String
    let dismiss: () -> Void

    var body: some View {
        Button {
            withAnimation(AndyMotion.quick) { dismiss() }
        } label: {
            Text(text).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(2).multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityHint("Hides this")
        .accessibilityIdentifier("andy-plan-line")
    }
}
