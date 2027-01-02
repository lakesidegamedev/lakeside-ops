import LakesideCore
import SwiftUI

struct AndyUsageWindow: Equatable {
    let turns: Int
    let inputTokens: Int
    let outputTokens: Int
    let cachedTokens: Int
    let cacheHitPct: Double?
    let p50Seconds: Double?
    let p90Seconds: Double?
    let listPriceUsd: Double
    let failedTurns: Int

    init(_ value: JSONValue) {
        turns = Int(value["turns"].number ?? 0)
        inputTokens = Int(value["inputTokens"].number ?? 0)
        outputTokens = Int(value["outputTokens"].number ?? 0)
        cachedTokens = Int(value["cachedTokens"].number ?? 0)
        cacheHitPct = value["cacheHitPct"].number
        p50Seconds = value["p50Seconds"].number
        p90Seconds = value["p90Seconds"].number
        listPriceUsd = value["listPriceUsd"].number ?? 0
        failedTurns = Int(value["failedTurns"].number ?? 0)
    }

    var totalTokens: Int { inputTokens + outputTokens }
}

struct AndyUsageModelRow: Equatable, Identifiable {
    let id: String
    let provider: String
    let model: String
    let turns: Int
    let listPriceUsd: Double
    let cacheHitPct: Double?
    let p50Seconds: Double?

    init?(_ value: JSONValue) {
        let model = value["model"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !model.isEmpty else { return nil }
        let provider = value["provider"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        self.id = provider + "/" + model
        self.provider = provider
        self.model = model
        self.turns = Int(value["turns"].number ?? 0)
        self.listPriceUsd = value["listPriceUsd"].number ?? 0
        self.cacheHitPct = value["cacheHitPct"].number
        self.p50Seconds = value["p50Seconds"].number
    }

    var shortName: String {
        let piece = model.split(separator: "/").last.map(String.init) ?? model
        return piece.count > 16 ? String(piece.prefix(15)) + "…" : piece
    }
}

struct AndyUsageQuota: Equatable, Identifiable {
    let id: String
    let provider: String
    let period: String
    let usedPct: Double
    let remainingPct: Double
    let resetsAt: Date?
    let state: String

    init?(_ value: JSONValue) {
        let provider = value["provider"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        let period = value["period"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !provider.isEmpty, !period.isEmpty else { return nil }
        self.id = provider + ":" + period
        self.provider = provider
        self.period = period
        self.usedPct = min(100, max(0, value["usedPct"].number ?? 0))
        self.remainingPct = min(100, max(0, value["remainingPct"].number ?? (100 - self.usedPct)))
        if let unix = value["resetsAt"].number, unix > 0 {
            self.resetsAt = Date(timeIntervalSince1970: unix)
        } else {
            self.resetsAt = nil
        }
        self.state = value["state"].string
    }
}

struct AndyUsageSummary: Equatable {
    let day: AndyUsageWindow
    let week: AndyUsageWindow
    let compressionDay: Int
    let compressionWeek: Int
    let models: [AndyUsageModelRow]
    let quotas: [AndyUsageQuota]
    let note: String

    init(_ value: JSONValue) {
        day = AndyUsageWindow(value["windows"]["24h"])
        week = AndyUsageWindow(value["windows"]["7d"])
        let fallbackCompression = Int(value["everywhere"]["compressionTokens"].number ?? 0)
        compressionDay = Int(value["everywhere"]["windows"]["24h"]["compressionTokens"].number ?? Double(fallbackCompression))
        compressionWeek = Int(value["everywhere"]["windows"]["7d"]["compressionTokens"].number ?? Double(fallbackCompression))
        models = value["models"].array.compactMap(AndyUsageModelRow.init)
        quotas = value["quotas"].array.compactMap(AndyUsageQuota.init)
        let rawNote = value["note"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        note = rawNote.isEmpty ? "Prices are public list prices, used to compare models. The studio pays flat plans." : rawNote
    }

    static func formatSeconds(_ seconds: Double) -> String {
        seconds < 60 ? String(format: "%.1fs", seconds) : AndyFormat.minutes(seconds)
    }

    var modelChart: AndyChart? {
        let top = Array(models.prefix(6))
        guard top.count >= 2 else { return nil }
        let json = JSONValue.object([
            "type": .string("bar"),
            "title": .string("Turns by model (7 days)"),
            "x": .array(top.map { .string($0.shortName) }),
            "series": .array([
                .object([
                    "name": .string("Turns"),
                    "values": .array(top.map { .number(Double($0.turns)) })
                ])
            ]),
            "horizontal": .bool(true)
        ])
        return AndyChart(json)
    }

    static func compactTokens(_ count: Int) -> String {
        if count >= 1_000_000 { return String(format: "%.1fM", Double(count) / 1_000_000) }
        if count >= 1_000 { return String(format: "%.0fK", Double(count) / 1_000) }
        return String(count)
    }

    static func usd(_ amount: Double) -> String {
        String(format: "$%.2f", amount)
    }
}

struct AndyUsageView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var summary: AndyUsageSummary?
    @State private var loading = true
    @State private var error: String?
    @State private var range = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                AndySheetHeader(title: "Usage")

                if let summary {
                    let window = range == 0 ? summary.day : summary.week
                    Picker("Window", selection: $range) {
                        Text("24 hours").tag(0)
                        Text("7 days").tag(1)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("andy-usage-window")

                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                        statTile("Turns", "\(window.turns)", detail: window.failedTurns > 0 ? "\(window.failedTurns) failed" : "No failures")
                        statTile("Tokens", AndyUsageSummary.compactTokens(window.totalTokens), detail: window.cacheHitPct.map { "\(Int($0.rounded()))% cached" } ?? "No cache data")
                        statTile("Latency", window.p50Seconds.map(AndyUsageSummary.formatSeconds) ?? "None", detail: window.p90Seconds.map { "p90 \(AndyUsageSummary.formatSeconds($0))" } ?? "Median turn")
                        statTile("Compression", AndyUsageSummary.compactTokens(range == 0 ? summary.compressionDay : summary.compressionWeek), detail: "Context compaction")
                        statTile("List weight", AndyUsageSummary.usd(window.listPriceUsd), detail: "Compare models")
                        statTile("Active models", "\(summary.models.count)", detail: "Past week")
                    }

                    if !summary.quotas.isEmpty {
                        section("Plan headroom") {
                            ForEach(Array(summary.quotas.enumerated()), id: \.element.id) { index, quota in
                                if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                                quotaRow(quota)
                            }
                        }
                    }

                    if let chart = summary.modelChart {
                        AndyChartCard(chart: chart)
                    }

                    if !summary.models.isEmpty {
                        section("Models (7 days)") {
                            ForEach(Array(summary.models.prefix(8).enumerated()), id: \.element.id) { index, model in
                                if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                                HStack(alignment: .firstTextBaseline, spacing: 10) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(model.shortName).font(.callout.weight(.semibold)).lineLimit(1)
                                        Text(model.provider.isEmpty ? "Unknown provider" : model.provider).font(.caption).foregroundStyle(AndyTheme.muted)
                                    }
                                    Spacer(minLength: 8)
                                    VStack(alignment: .trailing, spacing: 2) {
                                        Text("\(model.turns) turns").font(.callout.weight(.medium)).monospacedDigit()
                                        let bits = [
                                            model.cacheHitPct.map { "\(Int($0.rounded()))% cache" },
                                            model.p50Seconds.map(AndyUsageSummary.formatSeconds),
                                            AndyUsageSummary.usd(model.listPriceUsd)
                                        ].compactMap { $0 }
                                        Text(bits.joined(separator: " · ")).font(.caption).monospacedDigit().foregroundStyle(AndyTheme.muted)
                                    }
                                }
                            }
                        }
                    }

                    Text(summary.note)
                        .font(.footnote)
                        .foregroundStyle(AndyTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 4)
                } else if loading {
                    ProgressView("Loading usage…")
                        .frame(maxWidth: .infinity, minHeight: 160)
                } else {
                    VStack(spacing: 12) {
                        Text(error ?? "Usage is not available right now.")
                            .font(.callout)
                            .foregroundStyle(AndyTheme.muted)
                            .multilineTextAlignment(.center)
                        Button("Try again") { Task { await refresh() } }
                            .buttonStyle(AndyPill(solid: false))
                    }
                    .frame(maxWidth: .infinity, minHeight: 160)
                    .padding(20)
                    .andyCard(radius: 24)
                }
            }
            .padding(16)
        }
        .background(AndyTheme.solid.ignoresSafeArea())
        .refreshable { await refresh() }
        .task { await refresh() }
    }

    private func refresh() async {
        loading = summary == nil
        error = nil
        do {
            summary = try await store.loadUsage()
        } catch {
            self.error = error.localizedDescription
        }
        loading = false
    }

    private func statTile(_ title: String, _ value: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(AndyTheme.muted)
            Text(value).font(.title3.weight(.semibold)).monospacedDigit()
            Text(detail).font(.caption2).foregroundStyle(AndyTheme.muted).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .andyCard(radius: 20)
        .accessibilityElement(children: .combine)
    }

    private func quotaRow(_ quota: AndyUsageQuota) -> some View {
        let tint: Color = quota.usedPct >= 90 ? AndyTheme.danger : quota.usedPct >= 70 ? AndyTheme.warning : AndyTheme.healthy
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("\(quota.provider) · \(quota.period)")
                    .font(.callout.weight(.medium))
                Spacer()
                Text("\(Int(quota.usedPct.rounded()))% used")
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(tint)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(AndyTheme.raised)
                    Capsule()
                        .fill(tint)
                        .frame(width: max(4, geo.size.width * min(1, max(0, quota.usedPct / 100))))
                }
            }
            .frame(height: 6)
            if let resets = quota.resetsAt {
                Text("Resets \(resets, style: .relative)")
                    .font(.caption2)
                    .foregroundStyle(AndyTheme.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(AndyTheme.muted)
                .padding(.leading, 5)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 12) { content() }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .andyCard(radius: 24)
        }
    }
}
