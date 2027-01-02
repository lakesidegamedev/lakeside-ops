import Foundation

/// A message on its way to Andy. It is written down before it is sent, and its
/// ID goes with every try, so the server answers it once however often it is sent.
struct AndyOutgoing: Codable, Equatable, Identifiable {
    /// The conversation this message starts, when there is none yet.
    struct NewChat: Codable, Equatable {
        /// The same on every try, so only one conversation is ever made.
        let key: String
        let title: String
        var model: String?
        var effort: String?
        var fullAccess = false
    }

    let id: String
    var threadID: String
    let text: String
    var attachments: [String] = []
    let at: Date
    var newChat: NewChat?
    /// The work in progress it was meant to guide. It becomes an ordinary message once that work is over.
    var steers: String?
    /// What the owner had just been looking at, sent along so Andy knows what is meant.
    var context: [String: String]?

    var messageID: String { "msg_pending_" + id }
    var runID: String { "run_pending_" + id }
    var shown: String { text.isEmpty ? "Sending a photo" : text }

    func message(waiting: Bool) -> AndyMessage {
        var message = AndyMessage(id: messageID, role: .owner, text: shown, at: at, status: .final)
        message.waiting = waiting
        return message
    }
}

/// Everything not yet confirmed by the server, in the order it was written.
struct AndyOutbox: Codable, Equatable {
    private(set) var items: [AndyOutgoing] = []

    var isEmpty: Bool { items.isEmpty }
    var threadIDs: Set<String> { Set(items.map(\.threadID)) }

    func holds(_ threadID: String) -> Bool { items.contains { $0.threadID == threadID } }
    func item(messageID: String) -> AndyOutgoing? { items.first { $0.messageID == messageID } }

    mutating func add(_ item: AndyOutgoing) {
        guard !items.contains(where: { $0.id == item.id }) else { return }
        items.append(item)
    }

    @discardableResult
    mutating func remove(_ id: String) -> AndyOutgoing? {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return nil }
        return items.remove(at: index)
    }

    mutating func removeAll(in threadID: String) { items.removeAll { $0.threadID == threadID } }

    /// The conversation exists now, so everything written in it goes there.
    mutating func move(from old: String, to new: String) {
        for index in items.indices where items[index].threadID == old {
            items[index].threadID = new
            items[index].newChat = nil
        }
    }

    mutating func stopSteering(_ id: String) {
        if let index = items.firstIndex(where: { $0.id == id }) { items[index].steers = nil }
    }

    /// The next one that can go. Only the first of each conversation can, so words never overtake each other.
    func next(skipping: Set<String> = [], busy: (String) -> Bool = { _ in false }) -> AndyOutgoing? {
        var passed: Set<String> = []
        for item in items where passed.insert(item.threadID).inserted {
            if skipping.contains(item.id) || (item.steers == nil && busy(item.threadID)) { continue }
            return item
        }
        return nil
    }

    /// A conversation with its waiting messages at the end.
    func shown(in threadID: String, over messages: [AndyMessage]) -> [AndyMessage] {
        let missing = items.filter { item in item.threadID == threadID && !messages.contains { $0.id == item.messageID } }
        return missing.isEmpty ? messages : messages + missing.map { $0.message(waiting: true) }
    }
}

/// The outbox on disk. It is kept apart from the copies of conversations, because the phone may clear those to
/// make room and must never clear this.
struct AndyOutboxFile {
    private static let ioQueue = DispatchQueue(label: "net.lakesidegames.andy.outbox", qos: .utility)
    let url: URL

    static let standard: AndyOutboxFile? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        .map { AndyOutboxFile(url: $0.appendingPathComponent("andy-outbox.json")) }

    func load() -> AndyOutbox {
        guard let data = try? Data(contentsOf: url) else { return AndyOutbox() }
        return (try? JSONDecoder().decode(AndyOutbox.self, from: data)) ?? AndyOutbox()
    }

    func save(_ outbox: AndyOutbox) {
        guard !outbox.isEmpty else { return clear() }
        guard let data = try? JSONEncoder().encode(outbox) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, AndyCache.protection])
        var file = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? file.setResourceValues(values)
    }

    func saveAsync(_ outbox: AndyOutbox) {
        let copy = outbox
        let target = self
        Self.ioQueue.async {
            target.save(copy)
        }
    }

    func clear() { try? FileManager.default.removeItem(at: url) }

    func clearAsync() {
        let target = self
        Self.ioQueue.async {
            target.clear()
        }
    }

    static func settle() {
        ioQueue.sync {}
    }
}
