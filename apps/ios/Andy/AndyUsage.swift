import Foundation
import LakesideCore
import SwiftUI

/// What Andy used in a week, and how much is left on each plan.
struct AndyUsage: Equatable {
    struct Model: Equatable, Identifiable {
        let id: String
        let name: String
        let turns: Int
    }

    struct Plan: Equatable, Identifiable {
        let id: String
        let name: String
        let period: String
        let used: Double
        let resets: Date?
        let state: String
    }

    let turns: Int
    let tokens: Double
    /// The share of what the models read that they already had, from 0 to 100.
    let cached: Double?
    let models: [Model]
    let plans: [Plan]
    /// What automatic choice saved next to always using the large model, in percent of list price.
    let saved: Double?

    init?(_ value: JSONValue, router: JSONValue = .null) {
        let week = value["windows"]["7d"]
        guard let count = week["turns"].number else { return nil }
        turns = Int(count)
        tokens = (week["inputTokens"].number ?? 0) + (week["outputTokens"].number ?? 0)
        cached = week["cacheHitPct"].number
        models = value["models"].array.compactMap { item in
            let id = item["model"].string
            guard !id.isEmpty, let turns = item["turns"].number, turns > 0 else { return nil }
            return Model(id: item["provider"].string + "/" + id, name: AndyFormat.modelName(id), turns: Int(turns))
        }
        plans = value["quotas"].array.compactMap { item in
            let provider = item["provider"].string, period = item["period"].string
            guard !provider.isEmpty, let used = item["usedPct"].number else { return nil }
            return Plan(
                id: provider + "/" + period, name: Self.planName(provider), period: Self.periodName(period),
                used: min(100, max(0, used)), resets: item["resetsAt"].number.map { Date(timeIntervalSince1970: $0) }, state: item["state"].string
            )
        }
        saved = (router["savedPct"]["always_opus"].number).flatMap { $0 > 0 ? $0 : nil }
    }

    static func planName(_ provider: String) -> String {
        switch provider {
        case "ollama-cloud": return "Ollama"
        case "claude": return "Claude"
        case "google-ai-ultra", "gemini", "antigravity": return "Gemini"
        default: return provider.replacingOccurrences(of: "-", with: " ").capitalized
        }
    }

    static func periodName(_ period: String) -> String {
        switch period {
        case "session": return "this session"
        case "weekly": return "this week"
        default: return period.replacingOccurrences(of: "_", with: " ")
        }
    }
}

struct AndyUsageRows: View {
    let usage: AndyUsage

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            line("Turns", usage.turns.formatted())
            line("Tokens", usage.tokens.formatted(.number.notation(.compactName)))
            if let cached = usage.cached { line("Read from cache", percent(cached)) }
            if let saved = usage.saved { line("Cheaper than only using Opus", percent(saved)) }
            ForEach(usage.models.prefix(5)) { line($0.name, $0.turns == 1 ? "1 turn" : "\($0.turns.formatted()) turns") }
            if !usage.plans.isEmpty { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
            ForEach(usage.plans) { plan in
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("\(plan.name), \(plan.period)")
                        Spacer(minLength: 10)
                        Text(percent(100 - plan.used) + " left").monospacedDigit()
                    }
                    .font(.callout)
                    GeometryReader { area in
                        Capsule().fill(AndyTheme.hairline)
                            .overlay(alignment: .leading) {
                                Capsule().fill(tint(plan)).frame(width: area.size.width * (100 - plan.used) / 100)
                            }
                    }
                    .frame(height: 5)
                    if let resets = plan.resets, resets > Date() {
                        Text("Resets \(resets.formatted(date: .abbreviated, time: .shortened))").font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func percent(_ value: Double) -> String { "\(Int(value.rounded()))%" }

    private func tint(_ plan: AndyUsage.Plan) -> Color {
        plan.state == "hard" ? AndyTheme.danger : plan.state == "soft" ? AndyTheme.warning : AndyTheme.accent
    }

    private func line(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(AndyTheme.muted)
            Spacer(minLength: 10)
            Text(value).monospacedDigit().multilineTextAlignment(.trailing)
        }
        .font(.callout)
        .accessibilityElement(children: .combine)
    }
}
