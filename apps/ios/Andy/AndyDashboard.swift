import LakesideCore
import SwiftUI
import UniformTypeIdentifiers

enum AndyWidgetSize: String, CaseIterable {
    case small, medium, large

    var title: String {
        switch self {
        case .small: return "Small"
        case .medium: return "Wide"
        case .large: return "Large"
        }
    }
}

enum AndyTone: String {
    case good, warn, bad, calm

    var color: Color {
        switch self {
        case .good: return AndyTheme.healthy
        case .warn: return AndyTheme.warning
        case .bad: return AndyTheme.danger
        case .calm: return AndyTheme.muted
        }
    }

    var symbol: String {
        switch self {
        case .good: return "checkmark.circle.fill"
        case .warn: return "exclamationmark.triangle.fill"
        case .bad: return "exclamationmark.octagon.fill"
        case .calm: return "circle.fill"
        }
    }
}

/// One piece of a widget. Andy lays these out; the phone draws them.
indirect enum AndyWidgetBlock: Equatable {
    struct Figure: Equatable {
        let value: String
        let label: String
        let change: String
        let good: Bool?
        let tone: AndyTone?

        init(_ value: JSONValue) {
            self.value = value["value"].string
            label = value["label"].string
            change = value["change"].string
            if case .bool(let flag) = value["good"] { good = flag } else { good = nil }
            tone = AndyTone(rawValue: value["tone"].string)
        }
    }

    struct Row: Equatable {
        let title: String
        let detail: String
        let value: String
        let tone: AndyTone?
        let url: URL?
    }

    case figure(Figure)
    case figures([Figure])
    case chart(AndyChart)
    case list([Row], empty: String)
    case progress(Double, ring: Bool, label: String, detail: String)
    case status([Row])
    case text(String, quiet: Bool)
    case columns([AndyWidgetBlock])

    init?(_ value: JSONValue) {
        switch value["type"].string {
        case "figure":
            self = .figure(Figure(value))
        case "figures":
            let items = value["items"].array.map(Figure.init)
            guard !items.isEmpty else { return nil }
            self = .figures(items)
        case "chart":
            var body = value.object
            body["type"] = value["style"]
            guard let chart = AndyChart(.object(body)) else { return nil }
            self = .chart(chart)
        case "list":
            self = .list(value["items"].array.map { Self.row($0, title: "title") }, empty: value["empty"].string)
        case "status":
            self = .status(value["items"].array.map { Self.row($0, title: "label") })
        case "progress":
            self = .progress(min(1, max(0, value["value"].number ?? 0)), ring: value["style"].string == "ring", label: value["label"].string, detail: value["detail"].string)
        case "text":
            self = .text(value["text"].string, quiet: value["quiet"].bool)
        case "columns":
            let parts = value["blocks"].array.compactMap(AndyWidgetBlock.init)
            guard !parts.isEmpty else { return nil }
            self = .columns(parts)
        default:
            return nil
        }
    }

    private static func row(_ value: JSONValue, title: String) -> Row {
        Row(title: value[title].string, detail: value["detail"].string, value: value["value"].string, tone: AndyTone(rawValue: value["tone"].string), url: AndyWire.httpsURL(value["url"]))
    }
}

struct AndyWidget: Identifiable, Equatable {
    let id: String
    var title: String
    var size: AndyWidgetSize
    var accent: String
    var symbol: String
    var ask: String
    var blocks: [AndyWidgetBlock]
    var updatedAt: Date?
    var error: String?

    /// Converts raw internal tool/transport errors into short plain English for cards.
    static func plainError(_ raw: String) -> String {
        let low = raw.lowercased()
        if low.contains("host snapshot") || low.contains("stale or unavailable") {
            return "Host stats unavailable right now."
        }
        if low.contains("transport is down") || low.contains("reconnect requested") || low.contains("connection refused") || low.contains("do not retry") {
            return "Data source unreachable right now."
        }
        if low.contains("timed out") || low.contains("timeout") {
            return "Update timed out."
        }
        return raw
    }

    init?(_ value: JSONValue) {
        guard !value["id"].string.isEmpty else { return nil }
        id = value["id"].string
        title = value["title"].string
        size = AndyWidgetSize(rawValue: value["size"].string) ?? .medium
        accent = value["accent"].string
        symbol = value["symbol"].string
        ask = value["ask"].string
        blocks = value["blocks"].array.compactMap(AndyWidgetBlock.init)
        updatedAt = AndyWire.date(value["updatedAt"])
        error = nonempty(value["error"])
    }

    var color: Color {
        switch accent {
        case "mint": return AndyTheme.adaptive(0x7FCBAA, 0x2A7D5D)
        case "amber": return AndyTheme.adaptive(0xDDAF6B, 0x8F5D14)
        case "coral": return AndyTheme.adaptive(0xE59A86, 0xB0523B)
        case "violet": return AndyTheme.adaptive(0xAE9BE0, 0x6F54B8)
        case "blue": return AndyTheme.adaptive(0x6FA0E8, 0x2F62B5)
        default: return AndyTheme.adaptive(0xA9C3E0, 0x3B6A9C)
        }
    }

    /// Moves one widget to where another sits.
    static func moved(_ id: String, onto target: String, in list: [AndyWidget]) -> [AndyWidget] {
        guard id != target, let from = list.firstIndex(where: { $0.id == id }), let to = list.firstIndex(where: { $0.id == target }) else { return list }
        var next = list
        next.insert(next.remove(at: from), at: to)
        return next
    }
}

// MARK: - Layout

private struct AndyWidgetSpan: LayoutValueKey {
    static let defaultValue = AndyWidgetSize.medium
}

/// Two columns. Small widgets pair up; one left alone takes the whole row, so
/// there is never a hole.
struct AndyWidgetGrid: Layout {
    var gap: CGFloat = 11

    /// Which widgets share a row.
    static func rows(_ sizes: [AndyWidgetSize]) -> [[Int]] {
        var out: [[Int]] = []
        for (index, size) in sizes.enumerated() {
            if size == .small, let last = out.last, last.count == 1, sizes[last[0]] == .small {
                out[out.count - 1].append(index)
            } else {
                out.append([index])
            }
        }
        return out
    }

    private func measured(_ width: CGFloat, _ views: Subviews) -> [(items: [Int], width: CGFloat, height: CGFloat)] {
        Self.rows(views.map { $0[AndyWidgetSpan.self] }).map { row in
            let each = row.count == 2 ? (width - gap) / 2 : width
            let height = row.map { views[$0].sizeThatFits(ProposedViewSize(width: each, height: nil)).height }.max() ?? 0
            return (row, each, height)
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 360
        let rows = measured(width, subviews)
        return CGSize(width: width, height: rows.map(\.height).reduce(0, +) + gap * CGFloat(max(0, rows.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in measured(bounds.width, subviews) {
            for (column, index) in row.items.enumerated() {
                subviews[index].place(
                    at: CGPoint(x: bounds.minX + CGFloat(column) * (row.width + gap), y: y),
                    proposal: ProposedViewSize(width: row.width, height: row.height)
                )
            }
            y += row.height + gap
        }
    }
}

// MARK: - Dashboard

enum AndyThreadsTab: String, CaseIterable, Hashable {
    case chats, board, dashboard

    var title: String {
        switch self {
        case .chats: return "Chats"
        case .board: return "Workboard"
        case .dashboard: return "Dashboard"
        }
    }
}

/// Given its widgets instead of watching the store, so a reply being written
/// elsewhere never redraws it.
struct AndyDashboard: View, Equatable {
    let visible: Bool
    let widgets: [AndyWidget]
    let loaded: Bool
    let refreshing: Set<String>
    /// Held for its actions only.
    let store: AndyStore
    @State private var dragged: String?

    private let ideas = [
        "Make me a widget with turn times over the last day.",
        "Make me a widget with open support tickets, oldest first.",
        "Make me a small widget with players online today."
    ]

    static func == (left: AndyDashboard, right: AndyDashboard) -> Bool {
        left.visible == right.visible && left.widgets == right.widgets && left.loaded == right.loaded && left.refreshing == right.refreshing
    }

    var body: some View {
        if widgets.isEmpty {
            if loaded { empty } else { AndySpinner(size: 22).frame(maxWidth: .infinity).padding(.top, 90) }
        } else {
            let failingCount = widgets.filter { $0.error != nil }.count
            let showBanner = failingCount >= 2
            VStack(alignment: .leading, spacing: 12) {
                if showBanner {
                    HStack(spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(AndyTheme.warning)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(failingCount) widgets can’t reach their data right now")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.primary)
                            Text("Showing the last saved numbers until the link is back.")
                                .font(.caption)
                                .foregroundStyle(AndyTheme.muted)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .andyCard(radius: 18)
                    .accessibilityIdentifier("andy-dashboard-outage-banner")
                }
                AndyWidgetGrid {
                    ForEach(Array(widgets.enumerated()), id: \.element.id) { index, widget in
                        AndyWidgetCard(widget: widget, refreshing: refreshing.contains(widget.id), compactError: showBanner)
                            .equatable()
                            .modifier(AndyArrive(index: index, visible: visible))
                            .contentShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
                            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 26, style: .continuous))
                            .onTapGesture { ask(widget) }
                            .contextMenu { menu(widget) }
                            .onDrag {
                                dragged = widget.id
                                return NSItemProvider(object: widget.id as NSString)
                            }
                            .onDrop(of: [.plainText], delegate: AndyWidgetDrop(target: widget.id, dragged: $dragged, store: store))
                            .layoutValue(key: AndyWidgetSpan.self, value: widget.size)
                            .transition(.andyPop)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("andy-widget-\(widget.id)")
                    }
                }
                .animation(AndyMotion.settle, value: widgets.map { "\($0.id)\($0.size.rawValue)" })
            }
        }
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Ask Andy to keep an eye on something. He draws it here and it stays up to date by itself.")
                .font(.callout).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
            ForEach(Array(ideas.enumerated()), id: \.element) { index, idea in
                Button {
                    AndyHaptics.light()
                    store.startChat(idea)
                } label: {
                    HStack {
                        Text(idea).font(.callout).multilineTextAlignment(.leading)
                        Spacer(minLength: 8)
                        Image(systemName: "arrow.up.right").font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                    .padding(16)
                    .contentShape(Rectangle())
                    .andyCard(radius: 22)
                }
                .buttonStyle(AndyPress())
                .modifier(AndyArrive(index: index, visible: visible))
            }
        }
        .padding(.top, 10)
        .accessibilityIdentifier("andy-dashboard-empty")
    }

    private func ask(_ widget: AndyWidget) {
        AndyHaptics.light()
        store.startChat(widget.ask.isEmpty ? "Tell me more about \(widget.title)." : widget.ask)
    }

    @ViewBuilder private func menu(_ widget: AndyWidget) -> some View {
        let index = widgets.firstIndex { $0.id == widget.id } ?? 0
        Button("Ask about this", systemImage: "bubble.left") { ask(widget) }
        Button("Change it", systemImage: "wand.and.stars") { store.startChat("Change the \"\(widget.title)\" widget: ") }
        Button("Update now", systemImage: "arrow.clockwise") { store.refreshWidget(widget.id) }
        Menu("Size", systemImage: "rectangle.expand.vertical") {
            ForEach(AndyWidgetSize.allCases, id: \.self) { size in
                Button { store.resizeWidget(widget.id, size) } label: {
                    if size == widget.size { Label(size.title, systemImage: "checkmark") } else { Text(size.title) }
                }
            }
        }
        if index > 0 {
            Button("Move up", systemImage: "arrow.up") { store.moveWidget(widget.id, onto: widgets[index - 1].id) }
        }
        if index < widgets.count - 1 {
            Button("Move down", systemImage: "arrow.down") { store.moveWidget(widget.id, onto: widgets[index + 1].id) }
        }
        Button("Remove", systemImage: "trash", role: .destructive) { store.removeWidget(widget.id) }
    }
}

private struct AndyWidgetDrop: DropDelegate {
    let target: String
    @Binding var dragged: String?
    let store: AndyStore

    func dropEntered(info: DropInfo) {
        guard let dragged, dragged != target else { return }
        AndyHaptics.tick()
        store.moveWidget(dragged, onto: target)
    }

    func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .move) }

    func performDrop(info: DropInfo) -> Bool {
        dragged = nil
        return true
    }
}

/// A widget inside a reply. It is the same one the dashboard keeps.
struct AndyWidgetInline: View {
    let id: String
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        Group {
            if let widget = store.widgets.first(where: { $0.id == id }) {
                Button {
                    AndyHaptics.light()
                    store.threadsTab = .dashboard
                    store.panel = .threads
                } label: {
                    AndyWidgetCard(widget: widget, refreshing: false).equatable().contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .modifier(AndyArrive(index: 1))
                .accessibilityHint("Opens the dashboard")
            } else if store.widgetsLoaded {
                Text("This widget is no longer on the dashboard.").font(.footnote).foregroundStyle(AndyTheme.muted)
            } else {
                HStack(spacing: 9) {
                    AndySpinner(size: 13)
                    Text("Loading the widget").font(.footnote).foregroundStyle(AndyTheme.muted)
                }
            }
        }
        .task(id: id) { await store.loadWidgets() }
        .accessibilityIdentifier("andy-inline-widget-\(id)")
    }
}

// MARK: - Drawing

struct AndyWidgetCard: View, Equatable {
    let widget: AndyWidget
    let refreshing: Bool
    var compactError: Bool = false

    private var small: Bool { widget.size == .small }

    static func == (left: AndyWidgetCard, right: AndyWidgetCard) -> Bool {
        left.widget == right.widget && left.refreshing == right.refreshing && left.compactError == right.compactError
    }

    var body: some View {
        VStack(alignment: .leading, spacing: small ? 9 : 13) {
            HStack(spacing: 7) {
                Image(systemName: widget.symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(widget.color).frame(width: 16)
                Text(widget.title).font(.footnote.weight(.medium)).foregroundStyle(AndyTheme.muted).lineLimit(1)
                Spacer(minLength: 4)
                if refreshing { AndySpinner(size: 12) } else if !small { age }
            }
            if small { Spacer(minLength: 0) }
            ForEach(Array(widget.blocks.enumerated()), id: \.offset) { _, block in
                AndyWidgetBlockView(block: block, color: widget.color, small: small, tall: widget.size == .large)
            }
            if small { Spacer(minLength: 0) }
            if let error = widget.error {
                Label((small || compactError) ? "Not updating" : AndyWidget.plainError(error), systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(AndyTheme.warning).lineLimit(2)
            }
        }
        .padding(small ? 14 : 16)
        .frame(maxWidth: .infinity, minHeight: small ? 150 : nil, maxHeight: .infinity, alignment: .topLeading)
        .background {
            // One soft light in the widget's own colour, drawn once.
            RadialGradient(colors: [widget.color.opacity(0.16), widget.color.opacity(0)], center: .topLeading, startRadius: 0, endRadius: 210)
                .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        }
        .andyCard(radius: 26)
        .overlay { AndySheen(trigger: widget.updatedAt, tint: widget.color) }
        .lineSpacing(1)
    }

    @ViewBuilder private var age: some View {
        if let at = widget.updatedAt {
            TimelineView(.everyMinute) { context in
                Text(AndyFormat.stamp(at, now: context.date)).font(.caption2).foregroundStyle(AndyTheme.muted).monospacedDigit()
            }
        }
    }
}

private struct AndyWidgetBlockView: View {
    let block: AndyWidgetBlock
    let color: Color
    let small: Bool
    let tall: Bool
    @Environment(\.andyDrawn) private var drawn

    /// The same shape of number at zero, so the digits roll up from it.
    static func zeroed(_ value: String) -> String { String(value.map { $0.isASCII && $0.isNumber ? "0" : $0 }) }

    var body: some View {
        switch block {
        case .figure(let figure):
            number(figure, size: small ? 30 : 36)
        case .figures(let items):
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .topLeading), count: small ? 1 : min(items.count == 4 ? 2 : items.count, 3)), alignment: .leading, spacing: 12) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in number(item, size: small ? 20 : 24) }
            }
        case .chart(let chart):
            AndyChartCard(chart: chart, embedded: AndyChartCard.Embedded(tint: color, height: small ? 62 : tall ? 176 : 116, axes: !small))
        case .list(let rows, let empty):
            if rows.isEmpty {
                Text(empty).font(.subheadline).foregroundStyle(AndyTheme.muted)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(rows.prefix(small ? 3 : tall ? 8 : 5).enumerated()), id: \.offset) { index, row in
                        line(row, first: index == 0)
                    }
                }
            }
        case .status(let rows):
            VStack(alignment: .leading, spacing: 9) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    let tone = row.tone ?? .calm
                    HStack(spacing: 8) {
                        Image(systemName: tone.symbol).font(.system(size: tone == .calm ? 7 : 12)).foregroundStyle(tone.color).frame(width: 15)
                        Text(row.title).font(.subheadline).lineLimit(1)
                        Spacer(minLength: 6)
                        if !small, !row.detail.isEmpty { Text(row.detail).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1) }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        case .progress(let value, let ring, let label, let detail):
            if ring { dial(value, label, detail) } else { bar(value, label, detail) }
        case .text(let text, let quiet):
            Text(inline(text)).font(quiet ? .footnote : .subheadline).foregroundStyle(quiet ? AndyTheme.muted : AndyTheme.text)
                .lineLimit(small ? 4 : nil).fixedSize(horizontal: false, vertical: !small)
        case .columns(let parts):
            HStack(alignment: .top, spacing: 14) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    AndyWidgetBlockView(block: part, color: color, small: true, tall: false).frame(maxWidth: .infinity, alignment: .topLeading)
                }
            }
        }
    }

    private func number(_ figure: AndyWidgetBlock.Figure, size: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text(drawn ? figure.value : Self.zeroed(figure.value))
                    .font(.system(size: size, weight: .semibold))
                    .tracking(-0.6)
                    .monospacedDigit()
                    .foregroundStyle(figure.tone.map { $0 == .calm ? AndyTheme.text : $0.color } ?? AndyTheme.text)
                    .contentTransition(.numericText())
                    .lineLimit(1)
                    .minimumScaleFactor(0.55)
                if !figure.change.isEmpty {
                    Text(figure.change).font(.footnote.weight(.medium)).monospacedDigit()
                        .foregroundStyle(figure.good == nil ? AndyTheme.muted : figure.good == true ? AndyTheme.healthy : AndyTheme.danger)
                        .lineLimit(1).minimumScaleFactor(0.7)
                }
            }
            if !figure.label.isEmpty { Text(figure.label).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(2) }
        }
        .animation(AndyMotion.drift, value: figure.value)
        .animation(AndyMotion.draw.delay(0.14), value: drawn)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func line(_ row: AndyWidgetBlock.Row, first: Bool) -> some View {
        let content = HStack(alignment: .firstTextBaseline, spacing: 9) {
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title).font(small ? .footnote : .subheadline).lineLimit(1)
                if !small, !row.detail.isEmpty { Text(row.detail).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1) }
            }
            Spacer(minLength: 6)
            if !row.value.isEmpty {
                Text(row.value).font(.footnote.weight(.medium)).monospacedDigit().foregroundStyle(row.tone?.color ?? AndyTheme.text).lineLimit(1)
            } else if let tone = row.tone, tone != .calm {
                Image(systemName: tone.symbol).font(.caption).foregroundStyle(tone.color)
            }
        }
        .padding(.vertical, small ? 5 : 8)
        .contentShape(Rectangle())
        .overlay(alignment: .top) { if !first { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) } }
        .accessibilityElement(children: .combine)
        if let url = row.url { Link(destination: url) { content }.buttonStyle(AndyPress()) } else { content }
    }

    private func dial(_ value: Double, _ label: String, _ detail: String) -> some View {
        let side: CGFloat = small ? 76 : 88
        let ring = ZStack {
            Circle().stroke(color.opacity(0.18), lineWidth: 8)
            Circle().trim(from: 0, to: drawn ? value : 0).stroke(AngularGradient(colors: [color.opacity(0.55), color], center: .center, startAngle: .zero, endAngle: .degrees(360 * max(0.02, value))), style: StrokeStyle(lineWidth: 8, lineCap: .round)).rotationEffect(.degrees(-90))
            Text((drawn ? value : 0).formatted(.percent.precision(.fractionLength(0)))).font(.system(size: 17, weight: .semibold)).monospacedDigit().contentTransition(.numericText())
        }
        .frame(width: side, height: side)
        .padding(4)
        .shadow(color: color.opacity(0.35), radius: 8)
        .animation(AndyMotion.drift, value: value)
        .animation(AndyMotion.draw.delay(0.14), value: drawn)
        let words = VStack(alignment: small ? .center : .leading, spacing: 2) {
            if !label.isEmpty { Text(label).font(small ? .footnote : .subheadline.weight(.medium)).lineLimit(2) }
            if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(2) }
        }
        return Group {
            if small { VStack(spacing: 5) { ring; words }.frame(maxWidth: .infinity) } else { HStack(spacing: 16) { ring; words; Spacer(minLength: 0) } }
        }
        .accessibilityElement(children: .combine)
    }

    private func bar(_ value: Double, _ label: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).font(.subheadline).lineLimit(1)
                Spacer(minLength: 6)
                Text(value.formatted(.percent.precision(.fractionLength(0)))).font(.footnote.weight(.medium)).monospacedDigit()
            }
            GeometryReader { area in
                ZStack(alignment: .leading) {
                    Capsule().fill(color.opacity(0.18))
                    Capsule().fill(color).frame(width: max(7, area.size.width * (drawn ? value : 0)))
                }
            }
            .frame(height: 7)
            .animation(AndyMotion.drift, value: value)
            .animation(AndyMotion.draw.delay(0.14), value: drawn)
            if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(1) }
        }
        .accessibilityElement(children: .combine)
    }
}

extension AndyStore {
    /// Sample widgets for previews and tests.
    static var widgetFixtures: [AndyWidget] {
        let now = ISO8601DateFormatter().string(from: Date())
        let text = """
        [
        {"id":"wid_players","title":"Players today","size":"small","accent":"mint","symbol":"person.2","ask":"How many people played today?","updatedAt":"\(now)",
         "blocks":[{"type":"figure","value":"412","label":"Up on yesterday","change":"+8%","good":true}]},
        {"id":"wid_disk","title":"Disk used","size":"small","accent":"violet","symbol":"internaldrive","ask":"","updatedAt":"\(now)",
         "blocks":[{"type":"progress","style":"ring","value":0.62,"label":"","detail":""}]},
        {"id":"wid_turns","title":"Turn times","size":"medium","accent":"blue","symbol":"clock","ask":"How have turns been running?","updatedAt":"\(now)",
         "blocks":[{"type":"figure","value":"39 s","label":"","change":"4 s faster","good":true},
                   {"type":"chart","style":"area","unit":"s","x":["2 AM","4 AM","6 AM","8 AM","10 AM","12 PM","2 PM","4 PM","6 PM","8 PM"],"series":[{"name":"Turn time","values":[41,40,43,45,44,41,46,42,40,39]}]}]},
        {"id":"wid_tickets","title":"Waiting on us","size":"medium","accent":"amber","symbol":"ticket","ask":"Which tickets need an answer?","updatedAt":"\(now)",
         "blocks":[{"type":"list","empty":"No open tickets","items":[{"title":"Bond payout not showing","detail":"Checking the last payment","value":"3h","tone":"warn"},{"title":"Party page is blank on iPad","detail":"New","value":"5h"}]}]},
        {"id":"wid_health","title":"Game health","size":"large","accent":"coral","symbol":"waveform.path.ecg","ask":"","updatedAt":"\(now)",
         "blocks":[{"type":"status","items":[{"label":"Website","tone":"good","detail":"Quick"},{"label":"Turns","tone":"good","detail":"On time"},{"label":"Backups","tone":"warn","detail":"9h old"}]},
                   {"type":"text","text":"Everything players touch is fine.","quiet":true}]}
        ]
        """
        return ((try? JSONValue.parse(text))?.array ?? []).compactMap(AndyWidget.init)
    }
}
