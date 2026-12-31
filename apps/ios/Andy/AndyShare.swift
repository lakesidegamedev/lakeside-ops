import SwiftUI
import UIKit

/// A reply made ready to leave the app: no markdown, no controls, and none of
/// the private links that only open for the owner.
enum AndyShareText {
    static func clean(_ text: String) -> String { join(blocks(text)) }

    /// The parts worth sharing. Buttons, photos and offers stay behind.
    static func blocks(_ text: String) -> [AndyBlock] {
        AndyBlockParser.parse(text).filter { block in
            switch block {
            case .image, .divider, .next, .widget, .pending, .thread, .message, .gadget: return false
            default: return true
            }
        }
    }

    /// Blocks up to about this much text, and whether something was left out. The first one always stays.
    static func fitting(_ blocks: [AndyBlock], limit: Int) -> ([AndyBlock], Bool) {
        var out: [AndyBlock] = []
        var used = 0
        for block in blocks {
            used += lines(block).joined(separator: "\n").count
            if used > limit, !out.isEmpty { return (out, true) }
            out.append(block)
        }
        return (out, false)
    }

    private static func join(_ blocks: [AndyBlock]) -> String {
        var out = ""
        var listed = false
        for block in blocks {
            let text = lines(block).joined(separator: "\n")
            guard !text.isEmpty else { continue }
            let item: Bool
            if case .item = block { item = true } else { item = false }
            if !out.isEmpty { out += item && listed ? "\n" : "\n\n" }
            out += text
            listed = item
        }
        return out
    }

    static func lines(_ block: AndyBlock) -> [String] {
        switch block {
        case .paragraph(let text), .heading(_, let text), .quote(let text): return [AndyText.bare(text)]
        case .item(let marker, let text, let depth): return [String(repeating: "  ", count: depth) + marker + " " + AndyText.bare(text)]
        case .code(let code, _): return [code]
        case .table(let header, let rows):
            return rows.map { row in
                let rest = zip(header, row).dropFirst().filter { !$0.1.isEmpty }.map { AndyText.bare($0.0) + " " + AndyText.bare($0.1) }
                let name = AndyText.bare(row.first ?? "")
                return rest.isEmpty ? name : name + ": " + rest.joined(separator: ", ")
            }
        case .chart(let chart): return (chart.title.isEmpty ? [] : [chart.title]) + figures(chart) + (chart.note.isEmpty ? [] : [chart.note])
        case .stats(let stats): return stats.map { $0.label + ": " + $0.value + ($0.change.isEmpty ? "" : " (" + $0.change + ")") }
        case .choice(let choice):
            var out: [String] = []
            if !choice.title.isEmpty { out.append(AndyText.bare(choice.title)) }
            for (index, item) in choice.items.enumerated() {
                let prefix = choice.isMultiPart ? "\(index + 1). " : ""
                out.append(prefix + AndyText.bare(item.question))
                out.append(contentsOf: item.options.map { opt in opt.detail.isEmpty ? "• " + opt.label : "• " + opt.label + ": " + opt.detail })
            }
            return out
        case .people(let rows):
            return rows.map { row in
                [row.who.joined(separator: " and ") + (row.value.isEmpty ? "" : " (" + row.value + ")"), row.detail].filter { !$0.isEmpty }.joined(separator: ": ")
            }
        case .report(let report): return [report.line.isEmpty ? report.title : report.title + ": " + report.line]
        case .image, .divider, .next, .widget, .pending, .thread, .message, .gadget: return []
        }
    }

    /// Every point of a short chart. A long one gives its first and last.
    static func figures(_ chart: AndyChart) -> [String] {
        let points = chart.x.count <= 12 ? Array(chart.x.indices) : [0, chart.x.count - 1]
        return points.compactMap { index in
            let values = chart.series.compactMap { line -> String? in
                guard let value = line.values[index] else { return nil }
                return (chart.series.count > 1 ? line.name + " " : "") + chart.label(value)
            }
            return values.isEmpty ? nil : chart.x[index] + ": " + values.joined(separator: ", ")
        }
    }
}

/// The two ways to share a reply, for its long press menu.
struct AndyShareChoices: View {
    let message: AndyMessage
    let title: String?

    var body: some View {
        Button("Share as text", systemImage: "text.alignleft") {
            let text = AndyShareText.clean(message.text)
            guard !text.isEmpty else { return }
            AndyPresent.share([text])
        }
        Button("Share as image", systemImage: "photo") {
            guard let picture = AndySharePicture.draw(message, title: title) else { return }
            AndyPresent.share([picture])
        }
    }
}

/// A reply laid out as one picture. Everything in it is drawn at once, because
/// a picture never sees the animations and loading of the live cards.
struct AndySharePicture: View {
    static let width: CGFloat = 430
    let blocks: [AndyBlock]
    let cut: Bool
    let title: String?
    let date: Date

    @MainActor
    static func draw(_ message: AndyMessage, title: String?) -> UIImage? {
        let (blocks, cut) = AndyShareText.fitting(AndyShareText.blocks(message.text), limit: 3600)
        guard !blocks.isEmpty else { return nil }
        let scheme: ColorScheme = (UserDefaults.standard.string(forKey: "andy-look") ?? AndyAppearance.defaultValue) == AndyAppearance.light.rawValue ? .light : .dark
        let renderer = ImageRenderer(content: AndySharePicture(blocks: blocks, cut: cut, title: title, date: message.at)
            .environment(\.colorScheme, scheme)
            .environment(\.dynamicTypeSize, .large))
        renderer.proposedSize = ProposedViewSize(width: width, height: nil)
        renderer.scale = 3
        renderer.isOpaque = true
        return renderer.uiImage
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 11) {
                if let orb = UIImage(named: "orb.png") {
                    Image(uiImage: orb).resizable().scaledToFit().frame(width: 40, height: 40).padding(-5)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text("Andy").font(.headline)
                    if let title, !title.isEmpty { Text(title).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1) }
                }
                Spacer(minLength: 8)
                Text(date.formatted(.dateTime.month(.abbreviated).day().hour().minute())).font(.caption).foregroundStyle(AndyTheme.muted)
            }
            .padding(.bottom, 4)
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in draw(block) }
            if cut { Text("The rest is in the chat.").font(.footnote).foregroundStyle(AndyTheme.muted) }
        }
        .font(.body)
        .lineSpacing(4)
        .foregroundStyle(AndyTheme.text)
        .tint(AndyTheme.accent)
        .padding(26)
        .frame(width: Self.width, alignment: .leading)
        .background(AndyTheme.background)
    }

    @ViewBuilder private func draw(_ block: AndyBlock) -> some View {
        switch block {
        case .paragraph(let text): words(text)
        case .heading(let level, let text): words(text).font(level <= 1 ? .title3.weight(.semibold) : .body.weight(.semibold)).padding(.top, 4)
        case .item(let marker, let text, let depth):
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(marker).foregroundStyle(AndyTheme.muted)
                words(text)
            }
            .padding(.leading, CGFloat(depth) * 18)
            .padding(.top, -4)
        case .quote(let text):
            words(text).foregroundStyle(AndyTheme.muted).padding(.leading, 14)
                .overlay(alignment: .leading) { Capsule().fill(AndyTheme.border).frame(width: 2.5) }
        case .code(let code, _):
            card { Text(code).font(.system(.footnote, design: .monospaced)).fixedSize(horizontal: false, vertical: true) }
        case .stats(let stats):
            card { ForEach(Array(stats.enumerated()), id: \.offset) { _, stat in pair(stat.label, stat.value, note: stat.change) } }
        case .chart(let chart): card { AndyShareChart(chart: chart) }
        case .table(let header, let rows):
            card {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                    if header.count == 2 {
                        pair(AndyText.bare(row[0]), AndyText.bare(row[1]), note: "")
                    } else {
                        words(row[0]).font(.subheadline.weight(.semibold))
                        ForEach(1..<header.count, id: \.self) { column in
                            if !row[column].isEmpty { pair(AndyText.bare(header[column]), AndyText.bare(row[column]), note: "").font(.footnote) }
                        }
                    }
                }
            }
        case .people(let rows):
            card {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                    pair(row.who.joined(separator: " and "), row.value, note: "", strong: true)
                    if !row.detail.isEmpty { words(row.detail).font(.footnote).foregroundStyle(AndyTheme.muted) }
                }
            }
        default:
            card { ForEach(Array(AndyShareText.lines(block).enumerated()), id: \.offset) { _, line in Text(line).fixedSize(horizontal: false, vertical: true) } }
        }
    }

    private func words(_ text: String) -> some View {
        Text(inline(text)).fixedSize(horizontal: false, vertical: true)
    }

    private func pair(_ name: String, _ value: String, note: String, strong: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(name).fontWeight(strong ? .semibold : .regular).foregroundStyle(strong ? AndyTheme.text : AndyTheme.muted)
            Spacer(minLength: 8)
            Text(value).fontWeight(.semibold).monospacedDigit().multilineTextAlignment(.trailing)
            if !note.isEmpty { Text(note).font(.footnote).foregroundStyle(AndyTheme.muted) }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func card<Inside: View>(@ViewBuilder _ inside: () -> Inside) -> some View {
        VStack(alignment: .leading, spacing: 9, content: inside)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// A chart as still shapes. One line of figures under it keeps it exact.
private struct AndyShareChart: View {
    let chart: AndyChart

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            if !chart.title.isEmpty { Text(chart.title).font(.subheadline.weight(.semibold)) }
            if chart.kind == .line || chart.kind == .area { lines } else { bars }
            if chart.series.count > 1 {
                HStack(spacing: 14) {
                    ForEach(Array(chart.series.enumerated()), id: \.offset) { index, line in
                        HStack(spacing: 6) {
                            Circle().fill(ink(index)).frame(width: 8, height: 8)
                            Text(line.name).font(.caption)
                        }
                    }
                }
            }
            if !chart.note.isEmpty { Text(chart.note).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true) }
        }
    }

    private func ink(_ index: Int) -> Color { AndyTheme.series[index % AndyTheme.series.count] }

    private var values: [Double] { chart.series.flatMap { $0.values.compactMap { $0 } } }

    private var lines: some View {
        let low = values.min() ?? 0, high = values.max() ?? 1
        let span = high > low ? high - low : 1
        return VStack(spacing: 6) {
            ZStack {
                ForEach(Array(chart.series.enumerated()), id: \.offset) { index, line in
                    GeometryReader { area in
                        Path { path in
                            var drawing = false
                            for (place, value) in line.values.enumerated() {
                                guard let value else {
                                    drawing = false
                                    continue
                                }
                                let point = CGPoint(
                                    x: area.size.width * CGFloat(place) / CGFloat(max(1, line.values.count - 1)),
                                    y: area.size.height * CGFloat(1 - (value - low) / span)
                                )
                                if drawing { path.addLine(to: point) } else { path.move(to: point) }
                                drawing = true
                            }
                        }
                        .stroke(ink(index), style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))
                    }
                }
            }
            .frame(height: 120)
            .padding(.vertical, 3)
            HStack {
                Text(chart.x.first ?? "")
                Spacer()
                Text("\(chart.label(low)) to \(chart.label(high))")
                Spacer()
                Text(chart.x.last ?? "")
            }
            .font(.caption)
            .foregroundStyle(AndyTheme.muted)
        }
    }

    private var bars: some View {
        let top = max(values.map { abs($0) }.max() ?? 1, .leastNonzeroMagnitude)
        return VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(chart.x.enumerated()), id: \.offset) { place, name in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(name).font(.footnote).foregroundStyle(AndyTheme.muted)
                        Spacer(minLength: 8)
                        Text(chart.series.compactMap { line in line.values[place].map(chart.label) }.joined(separator: ", ")).font(.footnote.weight(.semibold)).monospacedDigit()
                    }
                    ForEach(Array(chart.series.enumerated()), id: \.offset) { index, line in
                        GeometryReader { area in
                            Capsule().fill(ink(index)).frame(width: max(3, area.size.width * CGFloat(abs(line.values[place] ?? 0) / top)))
                        }
                        .frame(height: 6)
                    }
                }
            }
        }
    }
}
