import SwiftUI

/// What the search found inside conversations, under the ones whose title matched.
struct AndySearchResults: View {
    @EnvironmentObject private var store: AndyStore
    @ObservedObject var search: AndySearch
    let known: [AndyThread]

    var body: some View {
        let elsewhere = AndySearchMerge.elsewhere(search.page.hits, known: known)
        let messages = AndySearchMerge.messages(search.page.hits)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(elsewhere) { hit in row(hit) }
            if !messages.isEmpty {
                Text("In messages").font(.footnote).foregroundStyle(AndyTheme.muted).padding(.top, elsewhere.isEmpty ? 0 : 18).padding(.bottom, 6)
                ForEach(messages) { hit in row(hit) }
            }
            if search.page.next != nil {
                Button(search.loadingMore ? "Loading" : "Show more") { search.more(in: store) }
                    .buttonStyle(AndyPill(solid: false, wide: true))
                    .disabled(search.loadingMore)
                    .padding(.top, 12)
                    .accessibilityIdentifier("andy-search-more")
            }
            if search.state == .looking, search.page.hits.isEmpty {
                HStack(spacing: 9) {
                    AndySpinner(size: 13)
                    Text("Looking in messages").font(.footnote).foregroundStyle(AndyTheme.muted)
                }
                .frame(minHeight: 30)
            }
            if search.state == .failed {
                Text("Messages could not be searched. Titles still can be.").font(.footnote).foregroundStyle(AndyTheme.muted)
                    .fixedSize(horizontal: false, vertical: true).frame(minHeight: 30, alignment: .leading)
            }
        }
        .padding(.horizontal, 6)
    }

    private func row(_ hit: AndySearchHit) -> some View {
        Button {
            AndyHaptics.light()
            Task { await store.openMessage(hit) }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(hit.messageID == nil ? marked(hit.threadTitle) : AttributedString(hit.threadTitle.isEmpty ? "Conversation" : hit.threadTitle))
                        .font(.callout.weight(.medium)).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(AndyFormat.relative(hit.at)).font(.caption).foregroundStyle(AndyTheme.muted)
                }
                if !hit.excerpt.isEmpty {
                    (Text(hit.messageID != nil && hit.role == .owner ? "You: " : "") + Text(marked(hit.excerpt)))
                        .font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(3).multilineTextAlignment(.leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 11)
            .overlay(alignment: .top) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("andy-search-\(hit.id)")
    }

    /// The words that were searched for, in bold.
    private func marked(_ text: String) -> AttributedString {
        var out = AttributedString()
        var from = text.startIndex
        for range in AndySearchMerge.ranges(of: search.page.words, in: text) {
            out += AttributedString(String(text[from..<range.lowerBound]))
            var word = AttributedString(String(text[range]))
            word.inlinePresentationIntent = .stronglyEmphasized
            word.foregroundColor = AndyTheme.text
            out += word
            from = range.upperBound
        }
        return out + AttributedString(String(text[from...]))
    }
}
