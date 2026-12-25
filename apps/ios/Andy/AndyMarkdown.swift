import Foundation
import SwiftUI

/// Block-aware Markdown so paragraphs, headings, lists and code keep their
/// shape. The previous single AttributedString collapsed headings such as
/// "#2046" into the paragraph and glued ticket updates together.
struct AndyMarkdown: View {
    let text: String
    var streaming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                if block.code {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(block.text)
                            .font(.system(.footnote, design: .monospaced))
                            .foregroundStyle(AndyTheme.text)
                            .textSelection(.enabled)
                            .padding(12)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                } else if let marker = block.marker {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(marker)
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(AndyTheme.muted)
                            .frame(minWidth: 16, alignment: .leading)
                            .accessibilityHidden(true)
                        Text(inline(block.text))
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else if let imageURL = block.imageURL {
                    Link(destination: imageURL) {
                        AsyncImage(url: imageURL) { phase in
                            switch phase {
                            case .success(let image):
                                image
                                    .resizable()
                                    .scaledToFit()
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .strokeBorder(AndyTheme.border.opacity(0.6), lineWidth: 0.75)
                                    )
                            case .failure:
                                HStack(spacing: 6) {
                                    Image(systemName: "photo")
                                    Text(block.text.isEmpty ? "Open screenshot" : block.text)
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(AndyTheme.accent)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            case .empty:
                                HStack(spacing: 8) {
                                    ProgressView()
                                        .controlSize(.small)
                                    Text("Loading screenshot")
                                        .font(.caption)
                                        .foregroundStyle(AndyTheme.muted)
                                }
                                .frame(maxWidth: .infinity, minHeight: 96)
                                .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            @unknown default:
                                EmptyView()
                            }
                        }
                    }
                    .buttonStyle(.plain)
                } else if block.text.hasPrefix("# ") {
                    Text(inline(String(block.text.dropFirst(2))))
                        .font(.system(.headline, design: .rounded).weight(.bold))
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                } else if block.text.hasPrefix("## ") {
                    Text(inline(String(block.text.dropFirst(3))))
                        .font(.system(.headline, design: .rounded).weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                } else if block.text.hasPrefix("### ") {
                    Text(inline(String(block.text.dropFirst(4))))
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(inline(block.text))
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .lineSpacing(2)
    }

    private func inline(_ value: String) -> AttributedString {
        (try? AttributedString(
            markdown: value,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(value)
    }

    private struct Block {
        var text: String
        var code: Bool
        var closed: Bool
        var marker: String? = nil
        var imageURL: URL? = nil
    }

    private func imageBlock(_ line: String) -> (alt: String, url: URL)? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("!["), trimmed.hasSuffix(")"),
              let mid = trimmed.range(of: "](") else { return nil }
        let alt = String(trimmed[trimmed.index(trimmed.startIndex, offsetBy: 2)..<mid.lowerBound])
        let rawURL = String(trimmed[mid.upperBound..<trimmed.index(before: trimmed.endIndex)]).trimmingCharacters(in: .whitespaces)
        guard rawURL.lowercased().hasPrefix("https://"), let url = URL(string: rawURL), url.host != nil else { return nil }
        return (alt, url)
    }

    private func listItem(_ line: String) -> (marker: String, content: String)? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        if ["- ", "* ", "+ "].contains(where: { trimmed.hasPrefix($0) }) {
            return ("•", String(trimmed.dropFirst(2)))
        }
        let digits = trimmed.prefix(while: { $0.isASCII && $0.isNumber })
        guard !digits.isEmpty, digits.count <= 4 else { return nil }
        let rest = trimmed.dropFirst(digits.count)
        guard rest.hasPrefix(". ") || rest.hasPrefix(") ") else { return nil }
        return ("\(digits).", String(rest.dropFirst(2)))
    }

    private var blocks: [Block] {
        var result: [Block] = []
        var lines: [String] = []
        var code = false
        for line in text.components(separatedBy: "\n") {
            if line.hasPrefix("```") {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n"), code: code, closed: true))
                    lines = []
                }
                code.toggle()
            } else if !code, let img = imageBlock(line) {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n"), code: false, closed: true))
                    lines = []
                }
                result.append(Block(text: img.alt, code: false, closed: true, imageURL: img.url))
            } else if !code, let item = listItem(line) {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n"), code: false, closed: true))
                    lines = []
                }
                result.append(Block(text: item.content, code: false, closed: true, marker: item.marker))
            } else if line.isEmpty && !code {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n"), code: false, closed: true))
                    lines = []
                }
            } else {
                lines.append(line)
            }
        }
        if !lines.isEmpty {
            result.append(Block(text: lines.joined(separator: "\n"), code: code, closed: !code))
        }
        return result
    }
}

struct AndyTimeMark: View {
    let date: Date

    var body: some View {
        Text(label)
            .font(.caption2.weight(.medium))
            .foregroundStyle(AndyTheme.muted)
            .frame(maxWidth: .infinity)
            .padding(.top, 2)
            .accessibilityAddTraits(.isHeader)
    }

    private var label: String {
        let seconds = Date().timeIntervalSince(date)
        if seconds >= -15, seconds < 60 {
            return "Just now"
        }
        if seconds >= 60, seconds < 18 * 3600 {
            let formatter = RelativeDateTimeFormatter()
            formatter.unitsStyle = .full
            return formatter.localizedString(for: date, relativeTo: Date())
        }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute())
    }

    static func shows(_ message: AndyMessage, after previous: AndyMessage?) -> Bool {
        guard let previous else { return true }
        return message.at.timeIntervalSince(previous.at) > 45 * 60
    }
}
