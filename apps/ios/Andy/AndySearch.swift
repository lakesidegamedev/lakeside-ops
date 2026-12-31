import Combine
import Foundation
import LakesideCore

/// One place where the words were found.
struct AndySearchHit: Identifiable, Equatable {
    let threadID: String
    let threadTitle: String
    /// Nil when the title matched.
    let messageID: String?
    let role: AndyMessageRole
    let at: Date
    let excerpt: String

    var id: String { messageID ?? "title-" + threadID }

    init?(_ value: JSONValue) {
        guard let threadID = nonempty(value["threadId"]), let at = AndyWire.date(value["createdAt"]) else { return nil }
        self.threadID = threadID
        threadTitle = value["threadTitle"].string
        messageID = nonempty(value["messageId"])
        guard messageID != nil || value["kind"].string == "title" else { return nil }
        role = value["role"].string == "owner" ? .owner : .andy
        self.at = at
        excerpt = value["excerpt"].string
    }
}

struct AndySearchPage: Equatable {
    var hits: [AndySearchHit] = []
    var words: [String] = []
    var next: String?

    init() {}

    init(_ value: JSONValue) {
        hits = value["items"].array.compactMap(AndySearchHit.init)
        words = value["words"].array.compactMap { nonempty($0) }
        next = nonempty(value["nextCursor"])
    }

    /// The following page, without anything already shown.
    mutating func add(_ page: AndySearchPage) {
        let known = Set(hits.map(\.id))
        hits += page.hits.filter { !known.contains($0.id) }
        next = page.next
    }
}

enum AndySearchMerge {
    /// Conversations on this phone that match. One whose only match is its last
    /// message leaves that to the message itself when it was found too.
    static func local(_ threads: [AndyThread], query: String, hits: [AndySearchHit]) -> [AndyThread] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !text.isEmpty else { return threads }
        let titled = Set(hits.filter { $0.messageID == nil }.map(\.threadID))
        let inside = Set(hits.filter { $0.messageID != nil }.map(\.threadID))
        return threads.filter { thread in
            thread.title.lowercased().contains(text) || titled.contains(thread.id)
                || (!inside.contains(thread.id) && thread.preview.lowercased().contains(text))
        }
    }

    /// Titles that matched in conversations this phone has not loaded.
    static func elsewhere(_ hits: [AndySearchHit], known: [AndyThread]) -> [AndySearchHit] {
        let ids = Set(known.map(\.id))
        return hits.filter { $0.messageID == nil && !ids.contains($0.threadID) }
    }

    static func messages(_ hits: [AndySearchHit]) -> [AndySearchHit] { hits.filter { $0.messageID != nil } }

    /// Where the words are in the text, in order and without overlaps.
    static func ranges(of words: [String], in text: String) -> [Range<String.Index>] {
        var found: [Range<String.Index>] = []
        for word in words where !word.isEmpty {
            var from = text.startIndex
            while from < text.endIndex, let range = text.range(of: word, options: .caseInsensitive, range: from..<text.endIndex), !range.isEmpty {
                found.append(range)
                from = range.upperBound
            }
        }
        var out: [Range<String.Index>] = []
        for range in found.sorted(by: { $0.lowerBound < $1.lowerBound }) {
            if let last = out.last, range.lowerBound <= last.upperBound {
                out[out.count - 1] = last.lowerBound..<max(last.upperBound, range.upperBound)
            } else {
                out.append(range)
            }
        }
        return out
    }
}

/// The search in Threads. It waits for a pause in the typing before it asks.
@MainActor
final class AndySearch: ObservableObject {
    enum State: Equatable { case idle, looking, ready, failed }

    @Published private(set) var page = AndySearchPage()
    @Published private(set) var state = State.idle
    @Published private(set) var loadingMore = false
    private var query = ""
    private var task: Task<Void, Never>?

    func look(for text: String, in store: AndyStore) {
        let next = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard next != query || state == .failed else { return }
        query = next
        task?.cancel()
        loadingMore = false
        guard store.canSearch, next.count >= 2 else {
            page = AndySearchPage()
            state = .idle
            return
        }
        state = .looking
        task = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled else { return }
            do {
                let found = try await store.search(next)
                guard let self, !Task.isCancelled, self.query == next else { return }
                self.page = found
                self.state = .ready
            } catch {
                guard let self, !Task.isCancelled, self.query == next else { return }
                self.page = AndySearchPage()
                self.state = .failed
            }
        }
    }

    func more(in store: AndyStore) {
        guard let cursor = page.next, !loadingMore else { return }
        loadingMore = true
        let asked = query
        task = Task { [weak self] in
            let found = try? await store.search(asked, cursor: cursor)
            guard let self, !Task.isCancelled, self.query == asked else { return }
            if let found { self.page.add(found) }
            self.loadingMore = false
        }
    }
}
