import SwiftUI
import UIKit

/// A reply drawn for a phone: comfortable text, and real controls for charts,
/// figures, tables and choices.
struct AndyMarkdown: View {
    let text: String
    var streaming = false
    /// The newest words are still fading in.
    var soft = false
    var names: [AndyName] = []
    /// Set only for the latest reply, where a choice can still be answered.
    var onChoose: ((String) -> Void)? = nil
    @Environment(\.andySplits) private var splits

    var body: some View {
        let blocks = AndyPart.grouped(AndyBlockParser.parse(text, streaming: streaming).filter { if case .next = $0 { return false } else { return true } }, splits: splits)
        VStack(alignment: .leading, spacing: 13) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, part in
                if part.offers.isEmpty {
                    AndyBlockView(block: part.block, soft: soft && index == blocks.count - 1, onChoose: index == blocks.count - 1 ? onChoose : nil)
                        .equatable()
                } else {
                    AndySplitCard(offers: part.offers)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .font(.system(.body))
        .lineSpacing(4)
        .environment(\.andyNames, names)
    }
}

private struct AndyBlockView: View, Equatable {
    let block: AndyBlock
    let soft: Bool
    let onChoose: ((String) -> Void)?

    static func == (left: AndyBlockView, right: AndyBlockView) -> Bool {
        left.block == right.block && left.soft == right.soft && (left.onChoose == nil) == (right.onChoose == nil)
    }

    var body: some View {
        switch block {
        case .paragraph(let text):
            AndyRichText(words(text)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        case .heading(let level, let text):
            AndyRichText(words(text))
                .font(level <= 1 ? .title3.weight(.semibold) : .body.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 5)
                .accessibilityAddTraits(.isHeader)
        case .item(let marker, let text, let depth):
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(marker)
                    .font(marker == "•" ? .body : .callout.monospacedDigit())
                    .foregroundStyle(AndyTheme.muted)
                    .accessibilityHidden(marker == "•")
                AndyRichText(words(text)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            .padding(.leading, CGFloat(depth) * 18)
            .padding(.top, -4)
        case .quote(let text):
            Text(inline(text))
                .foregroundStyle(AndyTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 14)
                .overlay(alignment: .leading) { Capsule().fill(AndyTheme.border).frame(width: 2.5) }
        case .code(let code, let language):
            AndyCodeBlock(code: code, language: language)
        case .divider:
            Rectangle().fill(AndyTheme.hairline).frame(height: 1)
        case .image(let alt, let url):
            AndyImageBlock(url: url, title: alt)
        case .table(let header, let rows):
            AndyTableBlock(header: header, rows: rows)
        case .chart(let chart):
            AndyChartCard(chart: chart)
        case .stats(let stats):
            AndyStatsCard(stats: stats)
        case .choice(let choice):
            AndyChoiceCard(choice: choice, onChoose: onChoose)
        case .gadget(let gadget):
            AndyGadgetCard(gadget: gadget, onChoose: onChoose)
        case .people(let rows):
            AndyPeopleCard(rows: rows)
        case .next:
            // Shown above the message box instead, by AndyFollowUps.
            EmptyView()
        case .message(let note):
            AndyPlayerNoteCard(note: note)
        case .thread(let offer):
            AndyThreadCard(offer: offer)
        case .report(let report):
            AndyThreadReportCard(report: report)
        case .widget(let id):
            AndyWidgetInline(id: id)
        case .pending(let kind):
            HStack(spacing: 9) {
                AndySpinner(size: 13)
                Text(pendingLabel(kind)).font(.footnote).foregroundStyle(AndyTheme.muted)
            }
            .frame(minHeight: 24)
        }
    }

    private func words(_ text: String) -> AttributedString {
        guard soft else { return inline(text) }
        var out = inline(AndyLoose.closed(text), keep: false)
        var end = out.endIndex
        for step in 0..<14 where end > out.startIndex {
            let start = out.index(beforeCharacter: end)
            out[start..<end].foregroundColor = AndyTheme.text.opacity(0.08 + 0.065 * Double(step))
            end = start
        }
        return out
    }

    private func pendingLabel(_ kind: String) -> String {
        switch kind {
        case "chart": return "Drawing a chart"
        case "stats": return "Adding the figures"
        case "ask": return "One question"
        case "gadget": return "Setting up controls"
        case "widget": return "Placing the widget"
        case "people": return "Looking up the names"
        case "next": return "Lining up what is next"
        case "thread": return "Setting up a thread"
        case "table": return "Laying out a table"
        default: return "Loading an image"
        }
    }
}

private struct AndyAskKey: EnvironmentKey {
    static let defaultValue: ((String) -> Void)? = nil
}

extension EnvironmentValues {
    var andyAsk: ((String) -> Void)? {
        get { self[AndyAskKey.self] }
        set { self[AndyAskKey.self] = newValue }
    }
}

/// Interactive sliders, toggles, and choice pills in one calm card.
private struct AndyGadgetCard: View {
    let gadget: AndyGadget
    let onChoose: ((String) -> Void)?
    @State private var numbers: [String: Double] = [:]
    @State private var toggles: [String: Bool] = [:]
    @State private var choices: [String: String] = [:]
    @Environment(\.andyAnswer) private var answer

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if !gadget.title.isEmpty {
                Text(inline(gadget.title))
                    .font(.body.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let onChoose {
                ForEach(Array(gadget.controls.enumerated()), id: \.element.id) { index, control in
                    if index > 0 {
                        Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
                    }
                    controlRow(control)
                }
                Button(gadget.applyLabel) {
                    AndyHaptics.medium()
                    onChoose(gadget.formattedAnswer(numbers: numbers, toggles: toggles, choices: choices))
                }
                .buttonStyle(AndyPill(wide: true))
            } else {
                let applied = answer.map(gadget.appliedValues) ?? [:]
                VStack(alignment: .leading, spacing: 7) {
                    ForEach(gadget.controls) { control in
                        HStack(spacing: 8) {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.caption)
                                .foregroundStyle(AndyTheme.accent)
                            Text(control.label).font(.callout)
                            Spacer(minLength: 6)
                            Text(applied[control.id] ?? fallbackLabel(control))
                                .font(.callout.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(AndyTheme.text)
                        }
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 26)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-gadget")
    }

    @ViewBuilder
    private func controlRow(_ control: AndyGadgetControl) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            switch control.kind {
            case .slider(let minVal, let maxVal, let step, let initial, let unit):
                let current = numbers[control.id] ?? initial
                HStack {
                    Text(control.label).font(.callout.weight(.medium))
                    Spacer()
                    Text(AndyGadgetControl.formatSlider(current, unit: unit))
                        .font(.callout.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(AndyTheme.accent)
                }
                if !control.detail.isEmpty {
                    Text(control.detail).font(.caption).foregroundStyle(AndyTheme.muted)
                }
                Slider(
                    value: Binding(
                        get: { numbers[control.id] ?? initial },
                        set: { numbers[control.id] = $0 }
                    ),
                    in: minVal...maxVal,
                    step: step
                )
                .tint(AndyTheme.accent)
            case .toggle(let initial):
                Toggle(isOn: Binding(
                    get: { toggles[control.id] ?? initial },
                    set: {
                        AndyHaptics.tick()
                        toggles[control.id] = $0
                    }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(control.label).font(.callout.weight(.medium))
                        if !control.detail.isEmpty {
                            Text(control.detail).font(.caption).foregroundStyle(AndyTheme.muted)
                        }
                    }
                }
                .tint(AndyTheme.accent)
            case .choice(let options, let initial):
                Text(control.label).font(.callout.weight(.medium))
                if !control.detail.isEmpty {
                    Text(control.detail).font(.caption).foregroundStyle(AndyTheme.muted)
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(options, id: \.self) { option in
                            let selected = (choices[control.id] ?? initial) == option
                            Button {
                                AndyHaptics.light()
                                choices[control.id] = option
                            } label: {
                                Text(option)
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(selected ? AndyTheme.onPrimary : AndyTheme.text)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(selected ? AndyTheme.primary : AndyTheme.raised, in: Capsule())
                            }
                            .buttonStyle(AndyPress())
                        }
                    }
                }
            }
        }
    }

    private func fallbackLabel(_ control: AndyGadgetControl) -> String {
        switch control.kind {
        case .slider(_, _, _, let value, let unit): return AndyGadgetControl.formatSlider(value, unit: unit)
        case .toggle(let value): return value ? "On" : "Off"
        case .choice(_, let value): return value
        }
    }
}

/// Shared memory cache so images inside long chats do not reload on scroll or zoom.
enum AndyImageCache {
    static let shared: NSCache<NSURL, UIImage> = {
        let cache = NSCache<NSURL, UIImage>()
        cache.countLimit = 40
        cache.totalCostLimit = 40 * 1024 * 1024
        return cache
    }()

    static func load(_ url: URL) async -> UIImage? {
        if let hit = shared.object(forKey: url as NSURL) { return hit }
        guard let (data, _) = try? await URLSession.shared.data(from: url),
              let raw = UIImage(data: data) else { return nil }
        let decoded = await raw.byPreparingForDisplay() ?? raw
        let cost = decoded.cgImage.map { $0.bytesPerRow * $0.height } ?? data.count
        shared.setObject(decoded, forKey: url as NSURL, cost: cost)
        return decoded
    }
}

struct AndyCachedImageView<Content: View>: View {
    let url: URL
    @ViewBuilder let content: (UIImage?, Bool) -> Content
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        content(image ?? AndyImageCache.shared.object(forKey: url as NSURL), failed)
            .task(id: url) {
                if let hit = AndyImageCache.shared.object(forKey: url as NSURL) {
                    image = hit
                    return
                }
                if let loaded = await AndyImageCache.load(url) {
                    image = loaded
                } else {
                    failed = true
                }
            }
    }
}

private let inlineMemo = AndyMemo<AttributedString>(limit: 1500)

/// Pass `keep: false` for words that are still changing.
func inline(_ value: String, keep: Bool = true) -> AttributedString {
    func read() -> AttributedString {
        (try? AttributedString(
            markdown: value,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(value)
    }
    return keep ? inlineMemo.value(for: value, make: read) : read()
}

/// Up to three columns as a grid. Wider tables become one short group per row,
/// so nothing needs sideways scrolling.
private struct AndyTableBlock: View {
    let header: [String]
    let rows: [[String]]
    @State private var expanded = false

    private var shown: [[String]] { expanded ? rows : Array(rows.prefix(8)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if header.count <= 3 { grid } else { stacked }
            if rows.count > 8 {
                Button(expanded ? "Show fewer" : "Show all \(rows.count)") { expanded.toggle() }
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(AndyTheme.accent)
                    .buttonStyle(AndyPress())
                    .frame(minHeight: 40)
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 20)
        .lineSpacing(1)
    }

    private var grid: some View {
        Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 0) {
            GridRow {
                ForEach(Array(header.enumerated()), id: \.offset) { index, title in
                    Text(inline(title))
                        .font(.footnote)
                        .foregroundStyle(AndyTheme.muted)
                        .padding(.vertical, 7)
                        .frame(maxWidth: .infinity, alignment: numeric(index) ? .trailing : .leading)
                }
            }
            ForEach(Array(shown.enumerated()), id: \.offset) { _, row in
                Rectangle().fill(AndyTheme.hairline).frame(height: 0.7).gridCellColumns(header.count)
                GridRow {
                    ForEach(Array(row.enumerated()), id: \.offset) { index, cell in
                        AndyRichText(inline(cell))
                            .font(.subheadline)
                            .monospacedDigit()
                            .padding(.vertical, 8)
                            .frame(maxWidth: .infinity, alignment: numeric(index) ? .trailing : .leading)
                            .multilineTextAlignment(numeric(index) ? .trailing : .leading)
                    }
                }
            }
        }
    }

    private var stacked: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.offset) { index, row in
                if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                VStack(alignment: .leading, spacing: 4) {
                    AndyRichText(inline(row[0])).font(.subheadline.weight(.semibold))
                    ForEach(1..<header.count, id: \.self) { column in
                        if !row[column].isEmpty {
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text(inline(header[column])).foregroundStyle(AndyTheme.muted)
                                Spacer(minLength: 8)
                                AndyRichText(inline(row[column])).monospacedDigit().multilineTextAlignment(.trailing)
                            }
                            .font(.footnote)
                        }
                    }
                }
                .padding(.vertical, 9)
            }
        }
    }

    private func numeric(_ column: Int) -> Bool {
        guard column > 0, !rows.isEmpty else { return false }
        return rows.allSatisfy { row in
            let cell = row[column]
            return cell.isEmpty || (cell.contains(where: \.isNumber) && cell.count <= 12)
        }
    }
}

/// One or more choices Andy needs in a single calm card. Option details live
/// right inside each row so you never have to scroll up.
private struct AndyChoiceCard: View {
    let choice: AndyChoice
    let onChoose: ((String) -> Void)?
    @State private var selections: [String: Set<String>] = [:]
    @Environment(\.andyAnswer) private var answer
    @EnvironmentObject private var store: AndyStore
    /// An answered card is one line until it is opened.
    @State private var opened = false

    private var answeredCount: Int {
        choice.items.filter { !(selections[$0.id]?.isEmpty ?? true) }.count
    }

    private var allAnswered: Bool {
        answeredCount == choice.items.count
    }

    var body: some View {
        if onChoose == nil, answer != nil, !opened { settled } else { card }
    }

    /// What was asked and what was said, out of the way of what comes next.
    private var settled: some View {
        let picked = answer.map(choice.pickedByItem) ?? [:]
        let said = choice.items.flatMap { picked[$0.id] ?? [] }.joined(separator: ", ")
        return Button { withAnimation(AndyMotion.quick) { opened = true } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 9) {
                Image(systemName: "checkmark.circle.fill").font(.footnote).foregroundStyle(AndyTheme.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text(inline(choice.isMultiPart && !choice.title.isEmpty ? choice.title : choice.headline))
                        .font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(2).multilineTextAlignment(.leading)
                    if !said.isEmpty { Text(said).font(.callout.weight(.semibold)).foregroundStyle(AndyTheme.text).lineLimit(2).multilineTextAlignment(.leading) }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityHint("Shows all the answers")
        .accessibilityIdentifier("andy-choice-settled")
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 14) {
            if choice.isMultiPart {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(inline(choice.title.isEmpty ? "Quick choices" : choice.title))
                        .font(.body.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 6)
                    if onChoose != nil {
                        Text("\(answeredCount) of \(choice.items.count)")
                            .font(.caption.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(allAnswered ? AndyTheme.healthy : AndyTheme.muted)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(AndyTheme.raised, in: Capsule())
                    }
                }
            }

            if let onChoose {
                ForEach(Array(choice.items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 {
                        Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
                    }
                    itemPicker(item, index: index, onChoose: onChoose)
                }

                if choice.isMultiPart || choice.multi {
                    let missing = max(0, choice.items.count - answeredCount)
                    Button(choice.isMultiPart ? (missing > 0 ? "Pick \(missing) more" : "Send answers") : "Send") {
                        let text = choice.formattedAnswer(selections)
                        guard !text.isEmpty else { return }
                        AndyHaptics.medium()
                        onChoose(text)
                    }
                    .buttonStyle(AndyPill(wide: true))
                    .disabled(!allAnswered)
                    .animation(AndyMotion.quick, value: answeredCount)
                }
                Button(choice.yesNo ? "Ask a question" : "Say something else") {
                    AndyHaptics.light()
                    store.focusComposerToken += 1
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(AndyTheme.muted)
                .buttonStyle(AndyPress())
                .accessibilityIdentifier("andy-choice-own")
            } else {
                answeredRecap
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 26)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-choice")
    }

    private func itemPicker(_ item: AndyChoiceItem, index: Int, onChoose: @escaping (String) -> Void) -> some View {
        let picked = selections[item.id] ?? []
        return VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    if choice.isMultiPart {
                        Text("\(index + 1)")
                            .font(.caption2.weight(.bold))
                            .monospacedDigit()
                            .foregroundStyle(picked.isEmpty ? AndyTheme.muted : AndyTheme.onPrimary)
                            .frame(width: 19, height: 19)
                            .background(picked.isEmpty ? AndyTheme.raised : AndyTheme.primary, in: Circle())
                    }
                    Text(inline(item.question))
                        .font(.body.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !item.detail.isEmpty {
                    Text(inline(item.detail))
                        .font(.footnote)
                        .foregroundStyle(AndyTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            VStack(spacing: 7) {
                ForEach(item.options, id: \.self) { option in
                    let isSelected = picked.contains(option.label)
                    Button {
                        AndyHaptics.light()
                        if choice.isMultiPart || item.multi {
                            var next = selections[item.id] ?? []
                            if item.multi {
                                if next.contains(option.label) { next.remove(option.label) } else { next.insert(option.label) }
                            } else {
                                next = [option.label]
                            }
                            withAnimation(AndyMotion.quick) {
                                selections[item.id] = next
                            }
                        } else {
                            onChoose(option.label)
                        }
                    } label: {
                        HStack(alignment: .top, spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.label)
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(AndyTheme.text)
                                    .multilineTextAlignment(.leading)
                                if !option.detail.isEmpty {
                                    Text(option.detail)
                                        .font(.caption)
                                        .foregroundStyle(AndyTheme.muted)
                                        .multilineTextAlignment(.leading)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)

                            if choice.isMultiPart || item.multi {
                                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                    .font(.body)
                                    .foregroundStyle(isSelected ? AndyTheme.accent : AndyTheme.muted.opacity(0.65))
                                    .padding(.top, 1)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .background(
                            isSelected ? AndyTheme.accent.opacity(0.16) : AndyTheme.raised,
                            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(isSelected ? AndyTheme.accent.opacity(0.55) : Color.clear, lineWidth: 1)
                        )
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(AndyPress())
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
        }
    }

    /// Chosen answers stay lit and the others step back.
    private var answeredRecap: some View {
        let byItem = answer.map(choice.pickedByItem) ?? [:]
        let anyPicked = byItem.values.contains { !$0.isEmpty }
        return VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(choice.items.enumerated()), id: \.element.id) { index, item in
                let chosen = byItem[item.id] ?? []
                if index > 0 {
                    Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(inline((choice.isMultiPart ? "\(index + 1). " : "") + item.question))
                        .font(.callout.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    ForEach(item.options, id: \.self) { option in
                        let mine = chosen.contains(option.label)
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Image(systemName: mine ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(mine ? AndyTheme.accent : AndyTheme.muted.opacity(0.45))
                            VStack(alignment: .leading, spacing: 1) {
                                Text(option.label)
                                    .fontWeight(mine ? .semibold : .regular)
                                    .foregroundStyle(mine ? AndyTheme.text : AndyTheme.muted)
                                if mine && !option.detail.isEmpty {
                                    Text(option.detail)
                                        .font(.caption)
                                        .foregroundStyle(AndyTheme.muted)
                                }
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .font(.callout)
                        .padding(.horizontal, 12)
                        .padding(.vertical, mine ? 9 : 4)
                        .background(mine ? AndyTheme.raised : .clear, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(mine ? .isSelected : [])
                    }
                }
            }
            if answer != nil, !anyPicked {
                Text("You answered in your own words.")
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
                    .padding(.horizontal, 12)
            }
        }
        .padding(.horizontal, -4)
    }
}

private struct AndyCodeBlock: View {
    let code: String
    let language: String
    @State private var copied = false
    @State private var wrapped = false

    private var lineCount: Int {
        code.isEmpty ? 0 : code.split(separator: "\n", omittingEmptySubsequences: false).count
    }

    var body: some View {
        let headerTitle = [language.isEmpty ? "Code" : language, lineCount > 1 ? "\(lineCount) lines" : nil]
            .compactMap { $0 }
            .joined(separator: " · ")
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                Text(headerTitle)
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button {
                    AndyHaptics.light()
                    wrapped.toggle()
                } label: {
                    Text(wrapped ? "No wrap" : "Wrap")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(wrapped ? AndyTheme.accent : AndyTheme.muted)
                        .padding(.horizontal, 8)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel(wrapped ? "Turn off line wrap" : "Wrap long lines")
                Button {
                    UIPasteboard.general.string = code
                    AndyHaptics.light()
                    copied = true
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
            }
            .padding(.leading, 14)
            .padding(.trailing, 8)
            Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
            if wrapped {
                Text(code)
                    .font(.system(.footnote, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(code)
                        .font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                }
                .andyKeepsDrag()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 18)
    }
}

private struct AndyImageBlock: View {
    let url: URL
    let title: String
    @State private var viewing = false

    var body: some View {
        Button { viewing = true } label: {
            AndyCachedImageView(url: url) { image, failed in
                if let image {
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(maxHeight: 420)
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                } else if failed {
                    Label(title.isEmpty ? "Open image" : title, systemImage: "photo")
                        .font(.footnote.weight(.medium))
                        .padding(14)
                        .andyCard(radius: 18)
                } else {
                    HStack(spacing: 9) {
                        AndySpinner(size: 14)
                        Text("Loading image").font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                    .frame(maxWidth: .infinity, minHeight: 150)
                    .andyCard(radius: 20)
                }
            }
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(title.isEmpty ? "Image" : title)
        .fullScreenCover(isPresented: $viewing) { AndyImageLightbox(url: url, title: title) }
    }
}

private struct AndyImageLightbox: View {
    let url: URL
    let title: String
    @Environment(\.dismiss) private var dismiss
    @State private var zoom: CGFloat = 1
    @State private var settled: CGFloat = 1
    @State private var pan: CGSize = .zero
    @State private var settledPan: CGSize = .zero

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()
            AndyCachedImageView(url: url) { image, _ in
                if let image {
                    Image(uiImage: image).resizable().scaledToFit()
                        .scaleEffect(zoom)
                        .offset(pan)
                        .gesture(
                            MagnifyGesture()
                                .onChanged { zoom = min(6, max(1, settled * $0.magnification)) }
                                .onEnded { _ in
                                    settled = zoom
                                    if zoom == 1 { withAnimation(AndyMotion.settle) { pan = .zero }; settledPan = .zero }
                                }
                                .simultaneously(with: DragGesture()
                                    .onChanged { value in
                                        guard zoom > 1 else { return }
                                        pan = CGSize(width: settledPan.width + value.translation.width, height: settledPan.height + value.translation.height)
                                    }
                                    .onEnded { value in
                                        settledPan = pan
                                        if zoom == 1, value.translation.height > 90 { dismiss() }
                                    })
                        )
                        .onTapGesture(count: 2) {
                            withAnimation(AndyMotion.settle) {
                                zoom = zoom > 1 ? 1 : 2.5
                                settled = zoom
                                pan = .zero
                                settledPan = .zero
                            }
                        }
                } else {
                    AndySpinner(tint: .white, size: 24)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            HStack {
                AndyRoundButton(symbol: "xmark", label: "Close") { dismiss() }
                Spacer()
                ShareLink(item: url) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 18, weight: .medium))
                        .frame(width: 46, height: 46)
                        .andyGlass(radius: 23, interactive: true)
                }
            }
            .padding(.horizontal, 16)
        }
        .foregroundStyle(.white)
        .environment(\.colorScheme, .dark)
        .accessibilityLabel(title)
    }
}
