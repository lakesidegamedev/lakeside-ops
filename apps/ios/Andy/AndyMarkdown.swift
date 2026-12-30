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

    var body: some View {
        let blocks = AndyBlockParser.parse(text, streaming: streaming).filter { if case .next = $0 { return false } else { return true } }
        VStack(alignment: .leading, spacing: 13) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                AndyBlockView(block: block, soft: soft && index == blocks.count - 1, onChoose: index == blocks.count - 1 ? onChoose : nil)
                    .equatable()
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
        case "widget": return "Placing the widget"
        case "people": return "Looking up the names"
        case "next": return "Lining up what is next"
        case "thread": return "Setting up a thread"
        case "table": return "Laying out a table"
        default: return "Loading an image"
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

/// A choice Andy needs. Tapping answers it; typing something else always works.
private struct AndyChoiceCard: View {
    let choice: AndyChoice
    let onChoose: ((String) -> Void)?
    @State private var picked: Set<String> = []
    @Environment(\.andyAnswer) private var answer

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(inline(choice.question)).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            if let onChoose {
                VStack(spacing: 8) {
                    ForEach(choice.options, id: \.self) { option in
                        Button {
                            AndyHaptics.light()
                            if choice.multi {
                                if picked.contains(option) { picked.remove(option) } else { picked.insert(option) }
                            } else {
                                onChoose(option)
                            }
                        } label: {
                            HStack(spacing: 10) {
                                Text(option).frame(maxWidth: .infinity, alignment: .leading).lineLimit(3)
                                if choice.multi {
                                    Image(systemName: picked.contains(option) ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(picked.contains(option) ? AndyTheme.text : AndyTheme.muted)
                                }
                            }
                            .font(.callout.weight(.medium))
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(AndyPress())
                        .accessibilityAddTraits(picked.contains(option) ? .isSelected : [])
                    }
                }
                if choice.multi {
                    Button("Send") { onChoose(choice.options.filter(picked.contains).joined(separator: ", ")) }
                        .buttonStyle(AndyPill(wide: true))
                        .disabled(picked.isEmpty)
                        .opacity(picked.isEmpty ? 0.45 : 1)
                }
            } else {
                answered
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 26)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-choice")
    }

    /// The choice stays lit and the others step back.
    private var answered: some View {
        let chosen = answer.map(choice.picked) ?? []
        return VStack(alignment: .leading, spacing: 4) {
            ForEach(choice.options, id: \.self) { option in
                let mine = chosen.contains(option)
                HStack(spacing: 10) {
                    Image(systemName: mine ? "checkmark.circle.fill" : "circle")
                        .foregroundStyle(mine ? AndyTheme.accent : AndyTheme.muted.opacity(0.5))
                    Text(option)
                        .fontWeight(mine ? .semibold : .regular)
                        .foregroundStyle(mine ? AndyTheme.text : AndyTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .font(.callout)
                .padding(.horizontal, 12)
                .padding(.vertical, mine ? 11 : 6)
                .background(mine ? AndyTheme.raised : .clear, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(mine ? .isSelected : [])
            }
            if answer != nil, chosen.isEmpty {
                Text("You answered in your own words.").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.horizontal, 12)
            }
        }
        .padding(.horizontal, -4)
    }
}

private struct AndyCodeBlock: View {
    let code: String
    let language: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "Code" : language).font(.caption).foregroundStyle(AndyTheme.muted)
                Spacer(minLength: 4)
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
                        .frame(minHeight: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
            }
            .padding(.horizontal, 14)
            .padding(.top, 4)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(.footnote, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 13)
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
            AsyncImage(url: url) { phase in
                switch phase {
                case .success(let image):
                    image.resizable().scaledToFit()
                        .frame(maxHeight: 420)
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                case .failure:
                    Label(title.isEmpty ? "Open image" : title, systemImage: "photo")
                        .font(.footnote.weight(.medium))
                        .padding(14)
                        .andyCard(radius: 18)
                default:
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
            AsyncImage(url: url) { phase in
                if case .success(let image) = phase {
                    image.resizable().scaledToFit()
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
