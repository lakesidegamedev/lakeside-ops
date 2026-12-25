import Foundation
import SwiftUI
import UIKit

/// Block-aware Markdown so paragraphs, headings, lists, blockquotes, code
/// blocks and hosted screenshots keep a clean editorial rhythm.
struct AndyMarkdown: View {
    let text: String
    var streaming = false
    @State private var viewingImage: IdentifiableImageURL? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                if block.code {
                    AndyCodeBlock(code: block.text, language: block.language)
                } else if block.divider {
                    Rectangle()
                        .fill(AndyTheme.hairline)
                        .frame(height: 1)
                        .padding(.vertical, 2)
                } else if block.pendingMedia {
                    HStack(spacing: 8) {
                        AndySpinner(tint: AndyTheme.accent, size: 13)
                        AndyShimmerText(text: "Preparing image…")
                            .font(.caption.weight(.medium))
                    }
                    .padding(.vertical, 4)
                } else if let quote = block.quote {
                    HStack(alignment: .top, spacing: 10) {
                        Capsule()
                            .fill(AndyTheme.accent.opacity(0.45))
                            .frame(width: 2.5)
                        Text(inline(quote))
                            .foregroundStyle(AndyTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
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
                    Button {
                        viewingImage = IdentifiableImageURL(url: imageURL, title: block.text)
                    } label: {
                        AsyncImage(url: imageURL) { phase in
                            switch phase {
                            case .success(let image):
                                image
                                    .resizable()
                                    .scaledToFit()
                                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                                            .strokeBorder(AndyTheme.border.opacity(0.65), lineWidth: 0.75)
                                    )
                                    .shadow(color: AndyTheme.shadow, radius: 10, x: 0, y: 3)
                            case .failure:
                                HStack(spacing: 7) {
                                    Image(systemName: "photo")
                                    Text(block.text.isEmpty ? "Open image" : block.text)
                                    Spacer(minLength: 4)
                                    Image(systemName: "arrow.up.right")
                                        .font(.caption2.weight(.bold))
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(AndyTheme.accent)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 10)
                                .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            case .empty:
                                HStack(spacing: 8) {
                                    AndySpinner(tint: AndyTheme.accent, size: 15)
                                    Text("Loading image")
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(AndyTheme.muted)
                                }
                                .frame(maxWidth: .infinity, minHeight: 112)
                                .background(AndyTheme.raised.opacity(0.75), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
                        .padding(.top, 2)
                } else if block.text.hasPrefix("## ") {
                    Text(inline(String(block.text.dropFirst(3))))
                        .font(.system(.headline, design: .rounded).weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 2)
                } else if block.text.hasPrefix("### ") {
                    Text(inline(String(block.text.dropFirst(4))))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 1)
                } else {
                    Text(inline(block.text))
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .lineSpacing(3)
        .sheet(item: $viewingImage) { item in
            AndyImageLightbox(url: item.url, title: item.title)
        }
    }

    private func inline(_ value: String) -> AttributedString {
        (try? AttributedString(
            markdown: value,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(value)
    }

    private struct Block {
        var text: String
        var code: Bool = false
        var language: String = ""
        var closed: Bool = true
        var marker: String? = nil
        var quote: String? = nil
        var imageURL: URL? = nil
        var divider: Bool = false
        var pendingMedia: Bool = false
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

    private func isMediaDirective(_ line: String) -> Bool {
        var trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.count >= 2, trimmed.hasPrefix("`"), trimmed.hasSuffix("`") {
            trimmed = String(trimmed.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
        }
        return trimmed.hasPrefix("MEDIA:")
    }

    private func isDivider(_ line: String) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.count >= 3 else { return false }
        let chars = Set(trimmed)
        return chars.count == 1 && (chars.contains("-") || chars.contains("*") || chars.contains("_"))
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
        var codeLang = ""
        for line in text.components(separatedBy: "\n") {
            if line.hasPrefix("```") {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n"), code: code, language: codeLang, closed: true))
                    lines = []
                }
                if !code {
                    codeLang = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                } else {
                    codeLang = ""
                }
                code.toggle()
            } else if !code, isMediaDirective(line) {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n")))
                    lines = []
                }
                if streaming {
                    result.append(Block(text: "", pendingMedia: true))
                }
            } else if !code, isDivider(line) {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n")))
                    lines = []
                }
                result.append(Block(text: "", divider: true))
            } else if !code, let img = imageBlock(line) {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n")))
                    lines = []
                }
                result.append(Block(text: img.alt, imageURL: img.url))
            } else if !code, line.trimmingCharacters(in: .whitespaces).hasPrefix("> ") {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n")))
                    lines = []
                }
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                result.append(Block(text: "", quote: String(trimmed.dropFirst(2))))
            } else if !code, let item = listItem(line) {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n")))
                    lines = []
                }
                result.append(Block(text: item.content, marker: item.marker))
            } else if line.isEmpty && !code {
                if !lines.isEmpty {
                    result.append(Block(text: lines.joined(separator: "\n")))
                    lines = []
                }
            } else {
                lines.append(line)
            }
        }
        if !lines.isEmpty {
            result.append(Block(text: lines.joined(separator: "\n"), code: code, language: codeLang, closed: !code))
        }
        return result
    }
}

private struct IdentifiableImageURL: Identifiable {
    let url: URL
    let title: String
    var id: String { url.absoluteString }
}

private struct AndyCodeBlock: View {
    let code: String
    let language: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(language.isEmpty ? "code" : language.lowercased())
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(AndyTheme.muted)
                Spacer(minLength: 4)
                Button {
                    UIPasteboard.general.string = code
                    AndyHaptics.light()
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        copied = false
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.caption2.weight(.semibold))
                        Text(copied ? "Copied" : "Copy")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(copied ? AndyTheme.healthy : AndyTheme.muted)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(AndyTheme.border.opacity(0.32))

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(AndyTheme.text)
                    .textSelection(.enabled)
                    .padding(12)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(AndyTheme.border.opacity(0.65), lineWidth: 0.75)
        )
    }
}

private struct AndyImageLightbox: View {
    let url: URL
    let title: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .scaledToFit()
                            .padding(12)
                    case .failure:
                        VStack(spacing: 12) {
                            Image(systemName: "photo.badge.exclamationmark")
                                .font(.title)
                                .foregroundStyle(.white.opacity(0.75))
                            Link("Open in Safari", destination: url)
                                .font(.callout.weight(.semibold))
                                .foregroundStyle(AndyTheme.accent)
                        }
                    case .empty:
                        AndySpinner(tint: .white, size: 22)
                    @unknown default:
                        EmptyView()
                    }
                }
            }
            .navigationTitle(title.isEmpty ? "Image" : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    ShareLink(item: url) {
                        Image(systemName: "square.and.arrow.up")
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}

struct AndyTimeMark: View {
    let date: Date

    var body: some View {
        Text(label)
            .font(.caption2.weight(.medium))
            .foregroundStyle(AndyTheme.muted)
            .frame(maxWidth: .infinity)
            .padding(.top, 4)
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
