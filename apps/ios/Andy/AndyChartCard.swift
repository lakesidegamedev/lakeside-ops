import Charts
import SwiftUI

/// A chart built for a phone: scrub lines or bars, tap donut slices or horizontal
/// rows, zoom to recent points, toggle series, ask about any point, or pin it.
struct AndyChartCard: View {
    /// Drawn inside a widget: no card of its own, one colour, nothing to touch.
    struct Embedded: Equatable {
        let tint: Color
        let height: CGFloat
        let axes: Bool
    }

    let chart: AndyChart
    var embedded: Embedded? = nil
    @State private var touched: Int?
    @State private var showTable = false
    @State private var windowChoice = 0 // 0 = All, 1 = Last half, 2 = Last 7
    @State private var hiddenSeries: Set<Int> = []
    @State private var pinned = false
    @Environment(\.andyDrawn) private var drawn
    @Environment(\.andyAsk) private var onAsk

    private var canZoom: Bool {
        embedded == nil && chart.kind != .donut && chart.x.count >= 6
    }

    private var zoomCount: Int? {
        guard canZoom else { return nil }
        switch windowChoice {
        case 1: return max(3, (chart.x.count + 1) / 2)
        case 2: return chart.x.count > 7 ? 7 : nil
        default: return nil
        }
    }

    private var visibleSeriesIndices: [Int] {
        guard chart.series.count > 1, embedded == nil else { return Array(chart.series.indices) }
        let kept = chart.series.indices.filter { !hiddenSeries.contains($0) }
        return kept.isEmpty ? Array(chart.series.indices) : kept
    }

    private var activeChart: AndyChart {
        let ranged = chart.sliced(last: zoomCount)
        return ranged.filtered(indices: visibleSeriesIndices)
    }

    private var focus: Int {
        let last = max(0, activeChart.x.count - 1)
        return min(max(0, touched ?? last), last)
    }

    var body: some View {
        if let embedded {
            VStack(alignment: .leading, spacing: 9) {
                switch chart.kind {
                case .donut: donut
                case .bar: bars
                case .line, .area: lines
                }
                if embedded.axes, chart.kind != .donut, chart.series.count > 1 { legend }
            }
            .mask(alignment: .leading) {
                Rectangle().scaleEffect(x: drawn ? 1 : 0, anchor: .leading).padding(-14)
            }
            .animation(AndyMotion.draw.delay(0.12), value: drawn)
            .animation(AndyMotion.drift, value: chart)
            .allowsHitTesting(false)
        } else {
            card
        }
    }

    private func ink(_ series: Int) -> Color {
        if activeChart.series.count == 1 && chart.series.count == 1 {
            return embedded?.tint ?? AndyTheme.series[0]
        }
        let original = visibleSeriesIndices.indices.contains(series) ? visibleSeriesIndices[series] : series
        return AndyTheme.series[original % AndyTheme.series.count]
    }

    private var axes: Bool { embedded?.axes ?? true }

    private var card: some View {
        VStack(alignment: .leading, spacing: 11) {
            header
            if canZoom || (chart.kind != .donut && chart.series.count > 1 && showTable == false) {
                controlsStrip
            }
            if showTable {
                table
            } else {
                switch activeChart.kind {
                case .donut: donut
                case .bar: bars
                case .line, .area: lines
                }
            }
            if let onAsk, touched != nil {
                askAboutFocus(onAsk)
            }
            if !chart.note.isEmpty {
                Text(chart.note).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 26)
        .lineSpacing(1)
        .andyKeepsDrag()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-chart")
    }

    // MARK: Header

    private var header: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                if !chart.title.isEmpty {
                    Text(chart.title).font(.subheadline).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    ForEach(Array(activeChart.series.enumerated()), id: \.offset) { index, series in
                        if let value = series.values[focus] {
                            if activeChart.series.count > 1 {
                                Circle().fill(ink(index)).frame(width: 7, height: 7)
                            }
                            Text(activeChart.label(value))
                                .font(activeChart.series.count > 1 ? .headline : .title2.weight(.semibold))
                                .contentTransition(.numericText())
                        }
                    }
                    if activeChart.x.indices.contains(focus) {
                        Text(activeChart.x[focus]).font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                    if let delta = activeChart.delta(at: touched, comparedToStart: touched == nil) {
                        Text(delta.text)
                            .font(.caption.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(delta.positive == nil ? AndyTheme.muted : delta.positive == true ? AndyTheme.healthy : AndyTheme.danger)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(AndyTheme.raised, in: Capsule())
                    }
                }
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.68)
                .frame(minHeight: 28, alignment: .leading)
            }
            Spacer(minLength: 4)
            HStack(spacing: 6) {
                if let onAsk, !chart.title.isEmpty {
                    Button {
                        AndyHaptics.light()
                        pinned = true
                        onAsk("Pin a live dashboard widget for \"\(chart.title)\" showing the same metric.")
                    } label: {
                        Image(systemName: pinned ? "pin.fill" : "pin")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(pinned ? AndyTheme.accent : AndyTheme.muted)
                            .frame(width: 32, height: 32)
                            .background(AndyTheme.raised, in: Circle())
                    }
                    .buttonStyle(AndyPress())
                    .accessibilityLabel("Pin to dashboard")
                }
                Button {
                    AndyHaptics.light()
                    withAnimation(AndyMotion.quick) { showTable.toggle() }
                } label: {
                    Image(systemName: showTable ? "chart.xyaxis.line" : "list.bullet")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                        .frame(width: 32, height: 32)
                        .background(AndyTheme.raised, in: Circle())
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel(showTable ? "Show chart" : "Show values")
            }
        }
    }

    private var controlsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                if canZoom {
                    zoomChip("All", tag: 0)
                    zoomChip("Half", tag: 1)
                    if chart.x.count > 7 { zoomChip("Last 7", tag: 2) }
                }
                if chart.kind != .donut, chart.series.count > 1, !showTable {
                    if canZoom { Rectangle().fill(AndyTheme.hairline).frame(width: 1, height: 16).padding(.horizontal, 2) }
                    ForEach(Array(chart.series.enumerated()), id: \.offset) { index, series in
                        let hidden = hiddenSeries.contains(index)
                        Button {
                            AndyHaptics.light()
                            withAnimation(AndyMotion.quick) {
                                if hidden {
                                    hiddenSeries.remove(index)
                                } else if visibleSeriesIndices.count > 1 {
                                    hiddenSeries.insert(index)
                                }
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Circle().fill(AndyTheme.series[index % AndyTheme.series.count].opacity(hidden ? 0.3 : 1)).frame(width: 7, height: 7)
                                Text(series.name).font(.caption.weight(.medium)).lineLimit(1)
                            }
                            .foregroundStyle(hidden ? AndyTheme.muted : AndyTheme.text)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(hidden ? Color.clear : AndyTheme.raised, in: Capsule())
                            .overlay(Capsule().strokeBorder(AndyTheme.hairline, lineWidth: hidden ? 0.8 : 0))
                        }
                        .buttonStyle(AndyPress())
                    }
                }
            }
        }
    }

    private func zoomChip(_ label: String, tag: Int) -> some View {
        let active = windowChoice == tag
        return Button {
            AndyHaptics.tick()
            withAnimation(AndyMotion.quick) {
                windowChoice = tag
                touched = nil
            }
        } label: {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(active ? AndyTheme.onPrimary : AndyTheme.muted)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(active ? AndyTheme.primary : AndyTheme.raised, in: Capsule())
        }
        .buttonStyle(AndyPress())
    }

    private func askAboutFocus(_ onAsk: @escaping (String) -> Void) -> some View {
        let xLabel = activeChart.x.indices.contains(focus) ? activeChart.x[focus] : ""
        let summary = activeChart.series.compactMap { series -> String? in
            guard let val = series.values[focus] else { return nil }
            let prefix = activeChart.series.count > 1 ? "\(series.name) " : ""
            return prefix + activeChart.label(val)
        }.joined(separator: ", ")
        return HStack(spacing: 8) {
            Button {
                AndyHaptics.light()
                let title = chart.title.isEmpty ? "this chart" : "\(chart.title)"
                onAsk("Why did \(title) hit \(summary) at \(xLabel)?")
            } label: {
                Label("Ask about \(xLabel)", systemImage: "sparkles")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.text)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(AndyTheme.raised, in: Capsule())
            }
            .buttonStyle(AndyPress())
            Button("Reset") {
                AndyHaptics.tick()
                withAnimation(AndyMotion.quick) { touched = nil }
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(AndyTheme.muted)
            Spacer()
        }
    }

    private var legend: some View {
        HStack(spacing: 14) {
            ForEach(Array(activeChart.series.enumerated()), id: \.offset) { index, series in
                HStack(spacing: 6) {
                    Circle().fill(ink(index)).frame(width: 7, height: 7)
                    Text(series.name).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
            }
        }
    }

    // MARK: Lines

    private struct Point: Identifiable {
        let series: Int
        let index: Int
        let value: Double
        var id: Int { series * 1000 + index }
    }

    private var points: [Point] {
        activeChart.series.enumerated().flatMap { series, data in
            data.values.enumerated().compactMap { index, value in
                value.map { Point(series: series, index: index, value: $0) }
            }
        }
    }

    private var ticks: [Int] {
        let last = activeChart.x.count - 1
        guard last > 3 else { return Array(0...max(0, last)) }
        let longest = activeChart.x.map(\.count).max() ?? 0
        let steps = longest > 6 ? 2 : 3
        return (0...steps).map { Int((Double($0) / Double(steps) * Double(last)).rounded()) }
    }

    private var range: ClosedRange<Double> {
        let values = points.map(\.value) + (activeChart.target.map { [$0] } ?? [])
        let low = values.min() ?? 0, high = values.max() ?? 1
        if activeChart.kind == .area { return min(0, low)...max(high * 1.08, 1e-9) }
        let pad = high > low ? (high - low) * 0.14 : max(abs(high) * 0.1, 1)
        let floor = low >= 0 ? max(0, low - pad) : low - pad
        return floor...(high + pad)
    }

    private var lines: some View {
        Chart {
            ForEach(points) { point in
                if activeChart.kind == .area, activeChart.series.count == 1 {
                    AreaMark(
                        x: .value("When", point.index),
                        yStart: .value("Base", range.lowerBound),
                        yEnd: .value("Value", point.value)
                    )
                    .foregroundStyle(LinearGradient(colors: [ink(0).opacity(0.30), ink(0).opacity(0.01)], startPoint: .top, endPoint: .bottom))
                    .interpolationMethod(.monotone)
                }
                LineMark(
                    x: .value("When", point.index),
                    y: .value("Value", point.value),
                    series: .value("Series", point.series)
                )
                .foregroundStyle(ink(point.series))
                .lineStyle(StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                .interpolationMethod(.monotone)
            }
            targetLine
            if touched != nil {
                RuleMark(x: .value("When", focus)).foregroundStyle(AndyTheme.border).lineStyle(StrokeStyle(lineWidth: 1))
            }
            ForEach(points.filter { $0.index == focus && embedded == nil }) { point in
                PointMark(x: .value("When", point.index), y: .value("Value", point.value))
                    .foregroundStyle(ink(point.series))
                    .symbolSize(70)
            }
        }
        .chartLegend(.hidden)
        .chartOverlay { proxy in
            if embedded != nil {
                GeometryReader { area in
                    ForEach(points.filter { $0.index == focus }) { point in
                        if let frame = proxy.plotFrame, let x = proxy.position(forX: point.index), let y = proxy.position(forY: point.value) {
                            AndyPulse(tint: ink(point.series)).position(x: area[frame].minX + x, y: area[frame].minY + y)
                        }
                    }
                }
            }
        }
        .chartXScale(domain: 0...max(1, activeChart.x.count - 1))
        .chartYScale(domain: range)
        .chartXAxis {
            AxisMarks(values: axes ? ticks : []) { mark in
                let index = mark.as(Int.self) ?? 0
                AxisValueLabel(anchor: index == 0 ? .topLeading : index == activeChart.x.count - 1 ? .topTrailing : .top) {
                    Text(activeChart.x[min(index, activeChart.x.count - 1)]).font(.caption2).foregroundStyle(AndyTheme.muted)
                }
            }
        }
        .chartYAxis { if axes { valueAxis } }
        .chartXSelection(value: Binding(get: { touched }, set: { next in
            let clamped = next.map { min(max(0, $0), activeChart.x.count - 1) }
            if clamped != touched {
                if clamped != nil { AndyHaptics.tick() }
                touched = clamped
            }
        }))
        .frame(height: embedded?.height ?? 168)
        .accessibilityLabel(spokenSummary)
    }

    @ChartContentBuilder private var targetLine: some ChartContent {
        if let target = activeChart.target {
            RuleMark(y: .value("Goal", target))
                .foregroundStyle(AndyTheme.muted)
                .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                .annotation(position: .top, alignment: activeChart.targetClearsStart ? .leading : .trailing, spacing: 2) {
                    Text("Goal \(activeChart.label(target))").font(.caption2).foregroundStyle(AndyTheme.muted)
                }
        }
    }

    private var valueAxis: some AxisContent {
        AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) { mark in
            AxisGridLine().foregroundStyle(AndyTheme.hairline)
            AxisValueLabel {
                Text(activeChart.label(mark.as(Double.self) ?? 0)).font(.caption2).foregroundStyle(AndyTheme.muted)
            }
        }
    }

    // MARK: Bars

    @ViewBuilder private var bars: some View {
        if activeChart.horizontal || (activeChart.series.count == 1 && (activeChart.x.map(\.count).max() ?? 0) > 7 && activeChart.x.count > 3) {
            rows
        } else {
            columns
        }
    }

    /// Tappable horizontal rows with dim/highlight feedback.
    private var rows: some View {
        let top = max(points.map { abs($0.value) }.max() ?? 1, 1e-9)
        return VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(activeChart.x.enumerated()), id: \.offset) { index, name in
                let selected = touched == index
                let dimmed = touched != nil && !selected
                Button {
                    guard embedded == nil else { return }
                    AndyHaptics.tick()
                    withAnimation(AndyMotion.quick) {
                        touched = selected ? nil : index
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(name).font(.footnote.weight(selected ? .semibold : .regular)).lineLimit(1)
                            Spacer(minLength: 8)
                            if activeChart.series.count == 1, let value = activeChart.series[0].values[index] {
                                Text(activeChart.label(value)).font(.footnote.weight(.medium)).monospacedDigit()
                            }
                        }
                        ForEach(Array(activeChart.series.enumerated()), id: \.offset) { number, series in
                            if let value = series.values[index] {
                                HStack(spacing: 7) {
                                    GeometryReader { area in
                                        UnevenRoundedRectangle(topLeadingRadius: 1.5, bottomLeadingRadius: 1.5, bottomTrailingRadius: 4, topTrailingRadius: 4)
                                            .fill(ink(number))
                                            .frame(width: max(3, area.size.width * abs(value) / top))
                                    }
                                    .frame(height: 9)
                                    if activeChart.series.count > 1 {
                                        Text(activeChart.label(value)).font(.caption2).foregroundStyle(AndyTheme.muted).monospacedDigit()
                                            .frame(width: 58, alignment: .trailing)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.vertical, 3)
                    .padding(.horizontal, selected ? 8 : 0)
                    .background(selected ? AndyTheme.raised : Color.clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .opacity(dimmed ? 0.42 : 1)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    private var columns: some View {
        Chart {
            ForEach(points) { point in
                BarMark(
                    x: .value("Name", String(point.index)),
                    y: .value("Value", point.value),
                    width: activeChart.series.count > 1 ? .automatic : .fixed(min(24, 200 / CGFloat(activeChart.x.count)))
                )
                .foregroundStyle(ink(point.series).opacity(touched == nil || touched == point.index ? 1 : 0.4))
                .position(by: .value("Series", point.series))
                .clipShape(UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4))
                .annotation(position: .top, spacing: 4) {
                    if activeChart.series.count == 1, activeChart.x.count <= 6, touched == nil, axes {
                        Text(activeChart.label(point.value)).font(.caption2.weight(.medium)).monospacedDigit()
                    }
                }
            }
            targetLine
        }
        .chartLegend(.hidden)
        .chartXScale(domain: activeChart.x.indices.map(String.init))
        .chartXAxis {
            AxisMarks(values: axes ? activeChart.x.indices.map(String.init) : []) { mark in
                let index = Int(mark.as(String.self) ?? "") ?? 0
                if activeChart.x.count <= 8 || ticks.contains(index) {
                    AxisValueLabel {
                        Text(activeChart.x[index]).font(.caption2).foregroundStyle(AndyTheme.muted).lineLimit(1)
                    }
                }
            }
        }
        .chartYAxis { if axes { valueAxis } }
        .chartXSelection(value: Binding(get: { touched.map(String.init) }, set: { next in
            let index = next.flatMap(Int.init)
            if index != touched {
                if index != nil { AndyHaptics.tick() }
                touched = index
            }
        }))
        .frame(height: embedded?.height ?? 178)
        .accessibilityLabel(spokenSummary)
    }

    // MARK: Donut

    private func shade(_ index: Int) -> Color {
        ink(0).opacity(1 - Double(index) * (0.76 / Double(max(1, activeChart.x.count - 1))))
    }

    private var donut: some View {
        let values = activeChart.series[0].values.map { $0 ?? 0 }
        let total = max(values.reduce(0, +), 1e-9)
        let activeIdx = touched.flatMap { values.indices.contains($0) ? $0 : nil }
        return HStack(spacing: 16) {
            ZStack {
                Chart(Array(values.enumerated()), id: \.offset) { index, value in
                    SectorMark(
                        angle: .value("Share", value),
                        innerRadius: .ratio(0.66),
                        angularInset: 1.4
                    )
                    .cornerRadius(3)
                    .foregroundStyle(shade(index).opacity(activeIdx == nil || activeIdx == index ? 1 : 0.34))
                }
                .chartLegend(.hidden)
                if embedded == nil {
                    VStack(spacing: 1) {
                        if let activeIdx {
                            Text((values[activeIdx] / total).formatted(.percent.precision(.fractionLength(0))))
                                .font(.headline.weight(.semibold))
                                .monospacedDigit()
                            Text(activeChart.x[activeIdx])
                                .font(.caption2)
                                .foregroundStyle(AndyTheme.muted)
                                .lineLimit(1)
                        } else {
                            Text(activeChart.label(total))
                                .font(.subheadline.weight(.semibold))
                                .monospacedDigit()
                            Text("Total")
                                .font(.caption2)
                                .foregroundStyle(AndyTheme.muted)
                        }
                    }
                    .frame(maxWidth: 68)
                }
            }
            .frame(width: embedded == nil ? 124 : 92, height: embedded == nil ? 124 : 92)
            .accessibilityLabel(spokenSummary)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(activeChart.x.enumerated()), id: \.offset) { index, name in
                    let selected = activeIdx == index
                    Button {
                        guard embedded == nil else { return }
                        AndyHaptics.tick()
                        withAnimation(AndyMotion.quick) {
                            touched = selected ? nil : index
                        }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            RoundedRectangle(cornerRadius: 2.5).fill(shade(index)).frame(width: 9, height: 9)
                            Text(name).font(.footnote.weight(selected ? .semibold : .regular)).lineLimit(2)
                            Spacer(minLength: 6)
                            Text(activeChart.unit.isEmpty || activeChart.unit == "%" ? (values[index] / total).formatted(.percent.precision(.fractionLength(0))) : activeChart.label(values[index]))
                                .font(.footnote.weight(.medium)).monospacedDigit()
                        }
                        .padding(.horizontal, selected ? 7 : 0)
                        .padding(.vertical, 3)
                        .background(selected ? AndyTheme.raised : Color.clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .opacity(activeIdx == nil || selected ? 1 : 0.45)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }

    // MARK: Values

    private var table: some View {
        VStack(spacing: 0) {
            if activeChart.series.count > 1 {
                HStack {
                    Spacer()
                    ForEach(Array(activeChart.series.enumerated()), id: \.offset) { _, series in
                        Text(series.name).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1).frame(width: 78, alignment: .trailing)
                    }
                }
                .padding(.bottom, 5)
            }
            ForEach(Array(activeChart.x.enumerated()), id: \.offset) { index, name in
                HStack {
                    Text(name).lineLimit(1)
                    Spacer(minLength: 8)
                    ForEach(Array(activeChart.series.enumerated()), id: \.offset) { _, series in
                        Text(series.values[index].map(activeChart.label) ?? "No data").monospacedDigit().frame(width: 78, alignment: .trailing)
                    }
                }
                .font(.footnote)
                .padding(.vertical, 6)
                .overlay(alignment: .top) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
            }
        }
    }

    private var spokenSummary: String {
        let parts = activeChart.series.map { series -> String in
            let pairs = zip(activeChart.x, series.values).compactMap { name, value in value.map { "\(name) \(activeChart.label($0))" } }
            return (activeChart.series.count > 1 ? series.name + ": " : "") + pairs.prefix(12).joined(separator: ", ")
        }
        return "\(activeChart.title). \(parts.joined(separator: ". "))"
    }
}

/// Two to four headline figures.
struct AndyStatsCard: View {
    let stats: [AndyStat]

    var body: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            ForEach(Array(stats.enumerated()), id: \.offset) { _, stat in
                VStack(alignment: .leading, spacing: 4) {
                    Text(stat.label).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(2)
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text(stat.value).font(.title2.weight(.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
                        if !stat.change.isEmpty {
                            Text(stat.change)
                                .font(.footnote.weight(.medium))
                                .monospacedDigit()
                                .foregroundStyle(stat.good == nil ? AndyTheme.muted : stat.good == true ? AndyTheme.healthy : AndyTheme.danger)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                        }
                    }
                }
                .padding(15)
                .frame(maxWidth: .infinity, alignment: .leading)
                .andyCard(radius: 22)
                .accessibilityElement(children: .combine)
            }
        }
        .lineSpacing(1)
        .accessibilityIdentifier("andy-stats")
    }
}
