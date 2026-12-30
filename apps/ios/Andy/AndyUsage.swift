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

    /// What one plan did for every surface together, and the lines set for it.
    struct Provider: Equatable, Identifiable {
        let id: String
        let calls: Int
        let tokens: Double
        let today: Double
        let soft: Double
        let hard: Double
        let daily: Int?

        var name: String { AndyUsage.planName(id) }
    }

    let turns: Int
    let tokens: Double
    let providers: [Provider]
    /// The Discord rooms that asked something this week.
    let rooms: [String]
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
        let everywhere = value["everywhere"]
        let usual = value["defaultLimits"]
        var lines: [String: JSONValue] = [:]
        for line in value["limits"].array { lines[line["provider"].string] = line }
        func total(_ value: JSONValue) -> Double { (value["inputTokens"].number ?? 0) + (value["outputTokens"].number ?? 0) }
        providers = everywhere["providers"].array.compactMap { item in
            let id = item["name"].string
            guard !id.isEmpty, id != "unknown" else { return nil }
            let line = lines[id] ?? .null
            return Provider(
                id: id, calls: Int(item["week"]["calls"].number ?? 0), tokens: total(item["week"]), today: total(item["day"]),
                soft: line["soft"].number ?? usual["soft"].number ?? 80, hard: line["hard"].number ?? usual["hard"].number ?? 95,
                daily: line["dailyTokens"].number.map { Int($0) }
            )
        }
        let inside: Set<String> = ["app", "scheduled", "helpers", "checks", "default"]
        rooms = everywhere["surfaces"].array.map { $0["name"].string }.filter { !$0.isEmpty && !inside.contains($0) }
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

/// What every surface used together, and where each plan slows down and stops.
struct AndyPlanRows: View {
    @EnvironmentObject private var store: AndyStore
    @Binding var usage: AndyUsage?
    @State private var problem: String?
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            ForEach(usage?.providers ?? []) { plan($0) }
            Text("Past the first line automatic choice uses a plan less, and past the second not at all. A model you pick yourself still works.")
                .font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
            if let problem { Text(problem).font(.footnote).foregroundStyle(AndyTheme.danger).fixedSize(horizontal: false, vertical: true) }
        }
        .disabled(busy)
    }

    private func plan(_ plan: AndyUsage.Provider) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 13) {
                choice("Use less at", now: Int(plan.soft), steps: [50, 60, 70, 80, 90].filter { Double($0) < plan.hard }) { set(plan, soft: Double($0)) }
                choice("Stop at", now: Int(plan.hard), steps: [70, 80, 90, 95, 100].filter { Double($0) > plan.soft }) { set(plan, hard: Double($0)) }
                HStack {
                    Text("Tokens a day")
                    Spacer()
                    Picker("Tokens a day", selection: Binding(get: { plan.daily ?? 0 }, set: { set(plan, daily: .some($0 == 0 ? nil : $0)) })) {
                        Text("No limit").tag(0)
                        ForEach(AndySteps.with(plan.daily, AndySteps.tokens), id: \.self) { Text($0.formatted(.number.notation(.compactName))).tag($0) }
                    }
                    .labelsHidden()
                }
            }
            .font(.callout)
            .padding(.top, 10)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(plan.name).font(.callout).foregroundStyle(AndyTheme.text)
                Text("\(plan.calls.formatted()) calls and \(short(plan.tokens)) tokens this week, \(short(plan.today)) today").font(.footnote).foregroundStyle(AndyTheme.muted)
            }
        }
        .tint(AndyTheme.muted)
        .accessibilityIdentifier("andy-plan-\(plan.id)")
    }

    private func short(_ value: Double) -> String { value.formatted(.number.notation(.compactName)) }

    private func choice(_ label: String, now: Int, steps: [Int], pick: @escaping (Int) -> Void) -> some View {
        HStack {
            Text(label)
            Spacer()
            Picker(label, selection: Binding(get: { now }, set: pick)) {
                ForEach(AndySteps.with(now, steps), id: \.self) { Text("\($0)% used").tag($0) }
            }
            .labelsHidden()
        }
    }

    private func set(_ plan: AndyUsage.Provider, soft: Double? = nil, hard: Double? = nil, daily: Int?? = nil) {
        guard !busy else { return }
        busy = true
        problem = nil
        Task { @MainActor in
            do {
                if let next = try await store.limitUsage(plan.id, soft: soft ?? plan.soft, hard: hard ?? plan.hard, daily: daily ?? plan.daily) { usage = next }
            } catch { problem = (error as? AndyAPIError)?.message ?? "Andy could not change that." }
            busy = false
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
