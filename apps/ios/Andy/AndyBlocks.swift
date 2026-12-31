import Foundation
import LakesideCore

struct AndyChartSeries: Equatable {
    let name: String
    let values: [Double?]
}

struct AndyChart: Equatable {
    enum Kind: String { case line, area, bar, donut }

    let kind: Kind
    let title: String
    let unit: String
    let x: [String]
    let series: [AndyChartSeries]
    let note: String
    let horizontal: Bool
    let target: Double?

    /// Nil when the data does not add up, so a wrong chart is never drawn.
    init?(_ value: JSONValue) {
        guard let kind = Kind(rawValue: value["type"].string) else { return nil }
        let x = value["x"].array.map(\.string)
        let series = value["series"].array.prefix(3).map { item in
            AndyChartSeries(name: item["name"].string, values: item["values"].array.map { entry in
                if case .number(let number) = entry, number.isFinite { return number }
                return nil
            })
        }
        guard x.count >= 2, x.count <= 60, !series.isEmpty,
              series.allSatisfy({ $0.values.count == x.count }),
              series.contains(where: { $0.values.contains { $0 != nil } }) else { return nil }
        if kind == .donut {
            let parts = series[0].values.compactMap { $0 }
            guard parts.count == x.count, parts.allSatisfy({ $0 >= 0 }), parts.reduce(0, +) > 0, x.count <= 6 else { return nil }
        }
        self.kind = kind
        self.title = value["title"].string
        self.unit = value["unit"].string
        self.x = x
        self.series = Array(series)
        self.note = value["note"].string
        self.horizontal = value["horizontal"].bool && kind == .bar
        if case .number(let target) = value["target"], target.isFinite { self.target = target } else { self.target = nil }
    }

    /// "$1.2K", "8%", "39 s". Currency leads, everything else follows.
    /// Which end of the goal line has room for its name: the one the data stays
    /// further away from.
    var targetClearsStart: Bool {
        guard let target, x.count > 2 else { return true }
        let edge = max(1, x.count / 3)
        func gap(_ range: Range<Int>) -> Double {
            series.flatMap { $0.values[range].compactMap { $0 } }.map { abs($0 - target) }.min() ?? 0
        }
        return gap(0..<edge) >= gap((x.count - edge)..<x.count)
    }

    /// Returns a chart trimmed to the most recent `last` points when possible.
    func sliced(last count: Int?) -> AndyChart {
        guard let count, count >= 2, count < x.count else { return self }
        let start = x.count - count
        let trimmedX = Array(x[start...])
        let trimmedSeries = series.map { AndyChartSeries(name: $0.name, values: Array($0.values[start...])) }
        return AndyChart(kind: kind, title: title, unit: unit, x: trimmedX, series: trimmedSeries, note: note, horizontal: horizontal, target: target)
    }

    /// Returns a copy containing only the requested series indices.
    func filtered(indices: [Int]) -> AndyChart {
        let kept = indices.filter { series.indices.contains($0) }.map { series[$0] }
        guard !kept.isEmpty else { return self }
        return AndyChart(kind: kind, title: title, unit: unit, x: x, series: kept, note: note, horizontal: horizontal, target: target)
    }

    /// Change from the previous visible point (or first to last when unscrubbed) for series 0.
    func delta(at index: Int?, comparedToStart: Bool = false) -> (text: String, positive: Bool?)? {
        guard let values = series.first?.values, values.count >= 2 else { return nil }
        let targetIndex = min(max(0, index ?? values.count - 1), values.count - 1)
        let baseIndex = comparedToStart ? 0 : max(0, targetIndex - 1)
        guard targetIndex > baseIndex, let current = values[targetIndex], let base = values[baseIndex] else { return nil }
        let diff = current - base
        if diff == 0 { return ("0", nil) }
        if unit != "%", abs(base) > 1e-9 {
            let pct = (diff / abs(base)) * 100
            let sign = pct > 0 ? "+" : ""
            return (String(format: "%@%.1f%%", sign, pct), diff > 0)
        }
        let sign = diff > 0 ? "+" : ""
        return (sign + label(diff), diff > 0)
    }

    private init(kind: Kind, title: String, unit: String, x: [String], series: [AndyChartSeries], note: String, horizontal: Bool, target: Double?) {
        self.kind = kind
        self.title = title
        self.unit = unit
        self.x = x
        self.series = series
        self.note = note
        self.horizontal = horizontal
        self.target = target
    }

    func label(_ value: Double) -> String {
        let size = abs(value)
        let text: String
        if size >= 10_000 {
            text = size.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)))
        } else if size >= 100 || size == size.rounded() {
            text = size.formatted(.number.precision(.fractionLength(0)))
        } else {
            text = size.formatted(.number.precision(.fractionLength(0...2)))
        }
        let sign = value < 0 ? "-" : ""
        if unit.isEmpty { return sign + text }
        if ["$", "€", "£", "¥"].contains(unit) { return sign + unit + text }
        if unit == "%" { return sign + text + "%" }
        return sign + text + " " + unit
    }
}

struct AndyGadgetControl: Equatable, Identifiable {
    enum Kind: Equatable {
        case slider(min: Double, max: Double, step: Double, value: Double, unit: String)
        case toggle(value: Bool)
        case choice(options: [String], value: String)
    }

    let id: String
    let label: String
    let detail: String
    let kind: Kind

    init?(_ value: JSONValue, fallbackID: String) {
        let label = value["label"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return nil }
        let rawID = value["id"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        let id = rawID.isEmpty ? fallbackID : rawID
        let detail = value["detail"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        switch value["type"].string {
        case "slider":
            guard let minVal = value["min"].number, let maxVal = value["max"].number, maxVal > minVal, minVal.isFinite, maxVal.isFinite else { return nil }
            let rawStep = value["step"].number ?? 1
            let step = rawStep > 0 && rawStep.isFinite ? rawStep : 1
            let initial = min(maxVal, max(minVal, value["value"].number ?? minVal))
            let unit = value["unit"].string.trimmingCharacters(in: .whitespacesAndNewlines)
            self.init(id: id, label: label, detail: detail, kind: .slider(min: minVal, max: maxVal, step: step, value: initial, unit: unit))
        case "toggle":
            self.init(id: id, label: label, detail: detail, kind: .toggle(value: value["value"].bool))
        case "choice":
            let options = value["options"].array.map { $0.string.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            guard options.count >= 2, options.count <= 6, Set(options).count == options.count else { return nil }
            let rawDefault = value["value"].string.trimmingCharacters(in: .whitespacesAndNewlines)
            let initial = options.contains(rawDefault) ? rawDefault : options[0]
            self.init(id: id, label: label, detail: detail, kind: .choice(options: options, value: initial))
        default:
            return nil
        }
    }

    private init(id: String, label: String, detail: String, kind: Kind) {
        self.id = id
        self.label = label
        self.detail = detail
        self.kind = kind
    }

    static func formatSlider(_ value: Double, unit: String) -> String {
        let text = value == value.rounded() ? String(Int(value.rounded())) : String(format: "%.1f", value)
        if unit.isEmpty { return text }
        if unit == "%" || ["$", "€", "£", "¥"].contains(unit) {
            return unit == "%" ? text + "%" : unit + text
        }
        return text + " " + unit
    }
}

struct AndyGadget: Equatable {
    let title: String
    let applyLabel: String
    let controls: [AndyGadgetControl]

    init?(_ value: JSONValue) {
        let raw = value["controls"].array
        guard !raw.isEmpty, raw.count <= 6 else { return nil }
        var built: [AndyGadgetControl] = []
        var seen = Set<String>()
        for (index, item) in raw.enumerated() {
            guard let control = AndyGadgetControl(item, fallbackID: "c\(index + 1)"), !seen.contains(control.id) else { return nil }
            seen.insert(control.id)
            built.append(control)
        }
        self.title = value["title"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        let apply = value["apply"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        self.applyLabel = apply.isEmpty ? "Apply" : apply
        self.controls = built
    }

    func formattedAnswer(numbers: [String: Double], toggles: [String: Bool], choices: [String: String]) -> String {
        controls.map { control in
            switch control.kind {
            case .slider(_, _, _, let initial, let unit):
                let value = numbers[control.id] ?? initial
                return "\(control.label): \(AndyGadgetControl.formatSlider(value, unit: unit))"
            case .toggle(let initial):
                let on = toggles[control.id] ?? initial
                return "\(control.label): \(on ? "On" : "Off")"
            case .choice(_, let initial):
                let chosen = choices[control.id] ?? initial
                return "\(control.label): \(chosen)"
            }
        }
        .joined(separator: "\n")
    }

    func appliedValues(in answer: String) -> [String: String] {
        var out: [String: String] = [:]
        let lines = answer.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
        for control in controls {
            let prefix = control.label + ": "
            if let line = lines.first(where: { $0.hasPrefix(prefix) }) {
                out[control.id] = String(line.dropFirst(prefix.count))
            }
        }
        return out
    }
}

struct AndyStat: Equatable {
    let label: String
    let value: String
    let change: String
    let good: Bool?
}

struct AndyChoiceOption: Equatable, Hashable {
    let label: String
    let detail: String

    init?(_ value: JSONValue) {
        switch value {
        case .string(let text):
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            self.label = trimmed
            self.detail = ""
        case .object:
            let label = value["label"].string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !label.isEmpty else { return nil }
            self.label = label
            self.detail = value["detail"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        default:
            return nil
        }
    }
}

struct AndyChoiceItem: Equatable, Identifiable {
    let id: String
    let question: String
    let detail: String
    let options: [AndyChoiceOption]
    let multi: Bool

    var optionLabels: [String] { options.map(\.label) }

    init?(_ value: JSONValue, fallbackID: String = "q1") {
        let question = value["question"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        let parsed = value["options"].array.compactMap(AndyChoiceOption.init)
        let labels = parsed.map(\.label)
        guard !question.isEmpty, parsed.count >= 2, parsed.count <= 6, Set(labels).count == labels.count else { return nil }
        let rawID = value["id"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        self.id = rawID.isEmpty ? fallbackID : rawID
        self.question = question
        self.detail = value["detail"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        self.options = parsed
        self.multi = value["multi"].bool
    }

    func picked(in answer: String) -> [String] {
        var rest = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        if optionLabels.contains(rest) { return [rest] }
        guard multi else { return [] }
        var found: [String] = []
        for option in optionLabels {
            if rest == option {
                return found + [option]
            }
            if rest.hasPrefix(option + ", ") {
                found.append(option)
                rest = String(rest.dropFirst(option.count + 2))
            }
        }
        return []
    }
}

struct AndyChoice: Equatable {
    let title: String
    let items: [AndyChoiceItem]

    var isMultiPart: Bool { items.count > 1 }
    var headline: String { title.isEmpty ? (items.first?.question ?? "") : title }
    /// Legacy single-question accessors kept for existing callers.
    var question: String { items.first?.question ?? "" }
    var options: [String] { items.first?.optionLabels ?? [] }
    var multi: Bool { items.first?.multi ?? false }

    init?(_ value: JSONValue) {
        let rawItems = value["questions"].array
        if !rawItems.isEmpty {
            guard rawItems.count >= 2, rawItems.count <= 6 else { return nil }
            var built: [AndyChoiceItem] = []
            var seen = Set<String>()
            for (index, raw) in rawItems.enumerated() {
                guard let item = AndyChoiceItem(raw, fallbackID: "q\(index + 1)"), !seen.contains(item.id) else { return nil }
                seen.insert(item.id)
                built.append(item)
            }
            self.title = value["title"].string.trimmingCharacters(in: .whitespacesAndNewlines)
            self.items = built
            return
        }
        guard let single = AndyChoiceItem(value, fallbackID: "q1") else { return nil }
        self.title = value["title"].string.trimmingCharacters(in: .whitespacesAndNewlines)
        self.items = [single]
    }

    /// Formats selected answers for sending back as one clear owner reply.
    func formattedAnswer(_ selections: [String: Set<String>]) -> String {
        guard isMultiPart else {
            guard let item = items.first, let chosen = selections[item.id] else { return "" }
            return item.optionLabels.filter(chosen.contains).joined(separator: ", ")
        }
        return items.enumerated().compactMap { index, item in
            guard let chosen = selections[item.id] else { return nil }
            let picked = item.optionLabels.filter(chosen.contains)
            guard !picked.isEmpty else { return nil }
            return "\(index + 1). \(item.question): \(picked.joined(separator: ", "))"
        }
        .joined(separator: "\n")
    }

    /// The options an answer names for a single-question card.
    func picked(in answer: String) -> [String] {
        items.first?.picked(in: answer) ?? []
    }

    /// The options an answer names for each question in a multi-part card.
    func pickedByItem(in answer: String) -> [String: [String]] {
        if !isMultiPart, let first = items.first {
            return [first.id: first.picked(in: answer)]
        }
        var result: [String: [String]] = [:]
        let lines = answer.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
        for (index, item) in items.enumerated() {
            let prefix = "\(index + 1). \(item.question): "
            if let line = lines.first(where: { $0.hasPrefix(prefix) }) {
                result[item.id] = item.picked(in: String(line.dropFirst(prefix.count)))
            } else if let line = lines.first(where: { $0.hasPrefix(item.question + ": ") }) {
                result[item.id] = item.picked(in: String(line.dropFirst(item.question.count + 2)))
            }
        }
        return result
    }
}

enum AndyBlock: Equatable {
    case paragraph(String)
    case heading(Int, String)
    case item(marker: String, text: String, depth: Int)
    case quote(String)
    case code(String, language: String)
    case divider
    case image(alt: String, url: URL)
    case table(header: [String], rows: [[String]])
    case chart(AndyChart)
    case stats([AndyStat])
    case choice(AndyChoice)
    case gadget(AndyGadget)
    case people([AndyPeopleRow])
    case next([String])
    /// Words for a player, sent only when the owner taps.
    case message(AndyPlayerNote)
    case thread(AndyThreadOffer)
    case report(AndyThreadReport)
    /// A dashboard widget, by its id.
    case widget(String)
    /// Something still arriving that would look broken half finished.
    case pending(String)

    static let nativeFences: Set<String> = ["chart", "stats", "ask", "gadget", "widget", "people", "next", "message", "thread", "report"]
}

/// Work done once for each piece of text that will not change.
final class AndyMemo<Value>: @unchecked Sendable {
    private final class Box {
        let value: Value
        init(_ value: Value) { self.value = value }
    }

    private let cache = NSCache<NSString, Box>()

    init(limit: Int) { cache.countLimit = limit }

    func value(for key: String, make: () -> Value) -> Value {
        if let box = cache.object(forKey: key as NSString) { return box.value }
        let made = make()
        cache.setObject(Box(made), forKey: key as NSString)
        return made
    }
}

/// Turns a reply into blocks the phone can draw. Works line by line, so a
/// reply that is still streaming never flickers between shapes.
enum AndyBlockParser {
    private static let finished = AndyMemo<[AndyBlock]>(limit: 800)
    private static let streamingPrefix = AndyMemo<[AndyBlock]>(limit: 64)

    /// A finished reply is read once, however often it is redrawn.
    /// Streaming replies reuse parsed blocks before the last paragraph break
    /// when it sits outside any code fence, turning long streams from O(N^2) to O(N).
    static func parse(_ text: String, streaming: Bool = false) -> [AndyBlock] {
        if !streaming {
            return finished.value(for: text) { read(text, streaming: false) }
        }
        guard text.count >= 256, let cut = safeStreamingSplit(in: text) else {
            return read(text, streaming: true)
        }
        let head = String(text[..<cut])
        let tail = String(text[cut...])
        let headBlocks = streamingPrefix.value(for: head) { read(head, streaming: false) }
        let tailBlocks = read(tail, streaming: true)
        return AndyThreadOffer.numbered(headBlocks + tailBlocks)
    }

    /// Finds the last blank-line boundary outside fenced code blocks so tables,
    /// JSON cards, and code blocks are never split while streaming.
    private static func safeStreamingSplit(in text: String) -> String.Index? {
        var inFence = false
        var lastSafe: String.Index?
        var index = text.startIndex
        while index < text.endIndex {
            let lineEnd = text[index...].firstIndex(of: "\n") ?? text.endIndex
            let line = text[index..<lineEnd].trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") {
                inFence.toggle()
            } else if !inFence, line.isEmpty, index > text.startIndex, lineEnd < text.endIndex {
                let nextStart = text.index(after: lineEnd)
                let nextEnd = text[nextStart...].firstIndex(of: "\n") ?? text.endIndex
                let nextLine = text[nextStart..<nextEnd].trimmingCharacters(in: .whitespaces)
                // Keep consecutive table/list rows together if the split lands mid-section.
                if !nextLine.hasPrefix("|") {
                    lastSafe = nextStart
                }
            }
            if lineEnd == text.endIndex { break }
            index = text.index(after: lineEnd)
        }
        return lastSafe
    }

    private static func read(_ text: String, streaming: Bool) -> [AndyBlock] {
        var out: [AndyBlock] = []
        var paragraph: [String] = []
        var table: [String] = []
        var fence: [String]?
        var language = ""

        func flushParagraph() {
            if !paragraph.isEmpty { out.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
        }
        func flushTable(final: Bool) {
            guard !table.isEmpty else { return }
            if let parsed = tableBlock(table) {
                out.append(parsed)
            } else if !final && table.count < 2 {
                out.append(.pending("table"))
            } else {
                out.append(.paragraph(table.joined(separator: "\n")))
            }
            table = []
        }

        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if fence != nil {
                if line.hasPrefix("```") {
                    out.append(fenced(fence ?? [], language: language))
                    fence = nil
                } else {
                    fence?.append(raw)
                }
                continue
            }
            if !line.hasPrefix("|") { flushTable(final: true) }
            if line.hasPrefix("```") {
                flushParagraph()
                language = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces).lowercased()
                fence = []
            } else if line.hasPrefix("|") {
                flushParagraph()
                table.append(line)
            } else if line.isEmpty {
                flushParagraph()
            } else if isMediaDirective(line) {
                flushParagraph()
                if streaming { out.append(.pending("image")) }
            } else if isDivider(line) {
                flushParagraph()
                out.append(.divider)
            } else if let image = image(line) {
                flushParagraph()
                out.append(image)
            } else if line == ">" || line.hasPrefix("> ") {
                flushParagraph()
                let quoted = String(line.dropFirst()).trimmingCharacters(in: .whitespaces)
                if case .quote(let before)? = out.last {
                    out[out.count - 1] = .quote(before + "\n" + quoted)
                } else {
                    out.append(.quote(quoted))
                }
            } else if let heading = heading(line) {
                flushParagraph()
                out.append(heading)
            } else if let item = item(line, raw: raw) {
                flushParagraph()
                out.append(item)
            } else {
                paragraph.append(line)
            }
        }
        flushParagraph()
        flushTable(final: !streaming)
        if let fence {
            if streaming, AndyBlock.nativeFences.contains(language) {
                out.append(.pending(language))
            } else {
                out.append(fenced(fence, language: language))
            }
        }
        return AndyThreadOffer.numbered(out)
    }

    private static func fenced(_ lines: [String], language: String) -> AndyBlock {
        let body = lines.joined(separator: "\n")
        guard AndyBlock.nativeFences.contains(language), let value = try? JSONValue.parse(body) else {
            return .code(body, language: language)
        }
        switch language {
        case "chart":
            if let chart = AndyChart(value) { return .chart(chart) }
        case "stats":
            let stats = value.array.prefix(4).compactMap { item -> AndyStat? in
                guard !item["label"].string.isEmpty, !item["value"].string.isEmpty else { return nil }
                let good: Bool?
                if case .bool(let flag) = item["good"] { good = flag } else { good = nil }
                return AndyStat(label: item["label"].string, value: item["value"].string, change: item["change"].string, good: good)
            }
            if !stats.isEmpty { return .stats(Array(stats)) }
        case "people":
            let rows = AndyPeopleRow.rows(value)
            if !rows.isEmpty { return .people(rows) }
        case "next":
            let steps = value.array.compactMap { nonempty($0) }
            if !steps.isEmpty { return .next(Array(steps.prefix(3))) }
        case "message":
            if let note = AndyPlayerNote(value) { return .message(note) }
        case "thread":
            if let offer = AndyThreadOffer(value) { return .thread(offer) }
        case "report":
            if let report = AndyThreadReport(value) { return .report(report) }
        case "gadget":
            if let gadget = AndyGadget(value) { return .gadget(gadget) }
        case "widget":
            if let id = nonempty(value["id"]) { return .widget(id) }
        default:
            if let choice = AndyChoice(value) { return .choice(choice) }
        }
        return .code(body, language: "json")
    }

    private static func heading(_ line: String) -> AndyBlock? {
        let marks = line.prefix(while: { $0 == "#" }).count
        guard marks >= 1, marks <= 6, line.dropFirst(marks).hasPrefix(" ") else { return nil }
        return .heading(marks, String(line.dropFirst(marks + 1)).trimmingCharacters(in: .whitespaces))
    }

    private static func item(_ line: String, raw: String) -> AndyBlock? {
        let indent = raw.prefix(while: { $0 == " " || $0 == "\t" }).reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        let depth = min(2, indent / 2)
        for mark in ["- ", "* ", "+ ", "• "] where line.hasPrefix(mark) {
            let content = String(line.dropFirst(2))
            if content.hasPrefix("[ ] ") { return .item(marker: "○", text: String(content.dropFirst(4)), depth: depth) }
            if content.lowercased().hasPrefix("[x] ") { return .item(marker: "✓", text: String(content.dropFirst(4)), depth: depth) }
            return .item(marker: "•", text: content, depth: depth)
        }
        let digits = line.prefix(while: { $0.isASCII && $0.isNumber })
        guard !digits.isEmpty, digits.count <= 3 else { return nil }
        let rest = line.dropFirst(digits.count)
        guard rest.hasPrefix(". ") || rest.hasPrefix(") ") else { return nil }
        return .item(marker: "\(digits).", text: String(rest.dropFirst(2)), depth: depth)
    }

    private static func image(_ line: String) -> AndyBlock? {
        guard line.hasPrefix("!["), line.hasSuffix(")"), let middle = line.range(of: "](") else { return nil }
        let alt = String(line[line.index(line.startIndex, offsetBy: 2)..<middle.lowerBound])
        let address = String(line[middle.upperBound..<line.index(before: line.endIndex)]).trimmingCharacters(in: .whitespaces)
        guard address.lowercased().hasPrefix("https://"), let url = URL(string: address), url.host != nil else { return nil }
        return .image(alt: alt, url: url)
    }

    private static func isMediaDirective(_ line: String) -> Bool {
        var value = line
        if value.count >= 2, value.hasPrefix("`"), value.hasSuffix("`") {
            value = String(value.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
        }
        return value.hasPrefix("MEDIA:")
    }

    private static func isDivider(_ line: String) -> Bool {
        guard line.count >= 3, let first = line.first, ["-", "*", "_"].contains(first) else { return false }
        return line.allSatisfy { $0 == first }
    }

    private static func cells(_ line: String) -> [String] {
        var body = Substring(line)
        if body.hasPrefix("|") { body = body.dropFirst() }
        if body.hasSuffix("|") { body = body.dropLast() }
        return body.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    }

    private static func tableBlock(_ lines: [String]) -> AndyBlock? {
        guard lines.count >= 2 else { return nil }
        let header = cells(lines[0]), rule = cells(lines[1])
        guard header.count >= 2, rule.count == header.count,
              rule.allSatisfy({ !$0.isEmpty && $0.contains("-") && $0.allSatisfy { "-:".contains($0) } }) else { return nil }
        let rows = lines.dropFirst(2).map { line -> [String] in
            let found = cells(line)
            return (0..<header.count).map { $0 < found.count ? found[$0] : "" }
        }
        return .table(header: header, rows: rows)
    }
}

/// Plain words from a reply, for previews and for speech.
enum AndyText {
    static func plain(_ text: String) -> String {
        AndyBlockParser.parse(text).compactMap { block -> String? in
            switch block {
            case .paragraph(let text), .heading(_, let text), .item(_, let text, _), .quote(let text): return bare(text)
            case .choice(let choice): return choice.isMultiPart ? ([choice.headline] + choice.items.map(\.question)).filter { !$0.isEmpty }.joined(separator: " ") : choice.question
            case .thread(let offer): return offer.title
            case .gadget(let gadget): return gadget.title.isEmpty ? gadget.controls.map(\.label).joined(separator: ", ") : gadget.title
            case .report(let report): return report.title + ": " + report.line
            default: return nil
            }
        }
        .joined(separator: " ")
        .replacingOccurrences(of: "\n", with: " ")
    }

    /// What is read aloud. Lines keep their breaks so the voice pauses there;
    /// charts, figures, tables and code are on screen and are not read.
    static func spoken(_ text: String, streaming: Bool) -> String {
        AndyBlockParser.parse(text, streaming: streaming).compactMap { block -> String? in
            switch block {
            case .paragraph(let text), .heading(_, let text), .item(_, let text, _), .quote(let text): return bare(text)
            case .choice(let choice):
                if choice.isMultiPart {
                    return choice.items.map { item in
                        item.question + " " + item.optionLabels.dropLast().joined(separator: ", ") + " or " + (item.optionLabels.last ?? "") + "?"
                    }.joined(separator: " ")
                }
                return choice.question + " " + choice.options.dropLast().joined(separator: ", ") + " or " + (choice.options.last ?? "") + "?"
            default: return nil
            }
        }
        .joined(separator: "\n")
    }

    /// Markdown marks removed, link names kept.
    static func bare(_ text: String) -> String {
        var out = ""
        let characters = Array(text)
        var index = 0
        while index < characters.count {
            let character = characters[index]
            if character == "[", let close = characters[index...].firstIndex(of: "]"),
               close + 1 < characters.count, characters[close + 1] == "(",
               let end = characters[(close + 1)...].firstIndex(of: ")") {
                out += String(characters[(index + 1)..<close])
                index = end + 1
                continue
            }
            if character == "*" || character == "`" {
                let spaced = index > 0 && index + 1 < characters.count && characters[index - 1] == " " && characters[index + 1] == " "
                if spaced { out.append(character) }
                index += 1
                continue
            }
            out.append(character)
            index += 1
        }
        return out
    }
}

/// The one line under the orb.
enum AndyHeadline {
    static func lines(moving: Int, waiting: Int, alerts: Int) -> (String, String) {
        let first: String
        switch moving {
        case 0: first = waiting == 0 ? "All quiet." : "Nothing moving."
        case 1: first = "One thing moving."
        default: first = "\(word(moving)) things moving."
        }
        let second: String
        if waiting == 1 {
            second = "One needs you."
        } else if waiting > 1 {
            second = "\(word(waiting)) need you."
        } else if alerts > 0 {
            second = alerts == 1 ? "One alert to look at." : "\(word(alerts)) alerts to look at."
        } else {
            second = moving == 0 ? "What should we do?" : "Nothing needs you."
        }
        return (first, second)
    }

    private static func word(_ number: Int) -> String {
        let words = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"]
        return number < words.count ? words[number] : "\(number)"
    }
}

/// How fast a waiting reply is let out: quicker the further behind it is.
enum AndyPace {
    static func step(waiting: Int) -> Int {
        waiting <= 0 ? 0 : max(1, Int((Double(waiting) * 0.13).rounded(.up)))
    }
}

/// Half-written marks closed or hidden, so a reply never flashes its markdown
/// while it is still arriving.
enum AndyLoose {
    static func closed(_ text: String) -> String {
        if text.components(separatedBy: "`").count.isMultiple(of: 2) { return text + "`" }
        var body = text
        if let open = body.lastIndex(of: "[") {
            let after = body[body.index(after: open)...]
            if let close = after.firstIndex(of: "]") {
                let rest = after[after.index(after: close)...]
                if rest.hasPrefix("("), !rest.contains(")") { body = String(body[..<open]) + String(after[..<close]) }
            } else {
                body.remove(at: open)
            }
        }
        if body.components(separatedBy: "**").count.isMultiple(of: 2) {
            if body.hasSuffix("**") { return String(body.dropLast(2)) }
            if body.hasSuffix("*") { return body + "*" }
            let trailing = body.reversed().prefix { $0 == " " }.count
            return String(body.dropLast(trailing)) + "**" + String(repeating: " ", count: trailing)
        }
        if body.hasSuffix("*"), !body.hasSuffix("**") { body.removeLast() }
        return body
    }
}

/// Step names from the server say what is happening. Once done they should say
/// what happened.
enum AndyStepWords {
    private static let past = [
        "Running": "Ran", "Opening": "Opened", "Reading": "Read", "Checking": "Checked", "Searching": "Searched",
        "Rendering": "Made", "Drawing": "Drew", "Inspecting": "Inspected", "Closing": "Closed", "Updating": "Updated",
        "Escalating": "Escalated", "Capturing": "Captured", "Launching": "Launched", "Clicking": "Clicked",
        "Typing": "Typed", "Sending": "Sent", "Scrolling": "Scrolled", "Controlling": "Used", "Working": "Worked",
        "Finding": "Found", "Using": "Used", "Waiting": "Waited", "Looking": "Looked", "Asking": "Asked",
        "Building": "Built", "Cleaning": "Cleaned", "Collecting": "Collected", "Comparing": "Compared",
        "Confirming": "Confirmed", "Counting": "Counted", "Fixing": "Fixed", "Marking": "Marked",
        "Restarting": "Restarted", "Reviewing": "Reviewed", "Saving": "Saved", "Setting": "Set",
        "Testing": "Tested", "Writing": "Wrote"
    ]

    static func finished(_ label: String, failed: Bool) -> String {
        let first = String(label.prefix { $0 != " " })
        if failed {
            guard past[first] != nil else { return label }
            return "Tried " + label.prefix(1).lowercased() + label.dropFirst()
        }
        guard let done = past[first] else { return label }
        return done + label.dropFirst(first.count)
    }

    /// Steps that say nothing once they are over.
    static func isFiller(_ label: String) -> Bool { label == "Thinking" || label == "Working on it" }
}
