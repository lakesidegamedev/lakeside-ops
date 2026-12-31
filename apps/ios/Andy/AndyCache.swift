import Foundation
import LakesideCore

/// The last overview and recent conversations, so the app opens on them instead
/// of waiting for the network. Encrypted until the phone is first unlocked after
/// a restart, never backed up, and deleted on sign out.
enum AndyCache {
    static let protection: Data.WritingOptions = .completeFileProtectionUntilFirstUserAuthentication
    /// How many conversations keep a copy of their newest messages.
    static let conversations = 40
    private final class Entry {
        let value: JSONValue
        let savedAt: Date
        init(value: JSONValue, savedAt: Date) {
            self.value = value
            self.savedAt = savedAt
        }
    }

    private static let queue = DispatchQueue(label: "andy-cache", qos: .utility)
    private static let memory: NSCache<NSString, Entry> = {
        let cache = NSCache<NSString, Entry>()
        cache.countLimit = 48
        return cache
    }()
    private static let lock = NSLock()
    private static let encoder = JSONEncoder()
    private static let decoder = JSONDecoder()

    private static var folder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("andy-overview", isDirectory: true)
    }

    private static func file(_ name: String) -> URL? {
        guard !name.isEmpty, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else { return nil }
        return folder?.appendingPathComponent(name + ".json")
    }

    static func save(_ name: String, _ value: JSONValue) {
        let now = Date()
        if file(name) != nil {
            memory.setObject(Entry(value: value, savedAt: now), forKey: name as NSString)
        }
        queue.async {
            guard let folder, let file = file(name), let data = try? encoded(value) else { return }
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: file, options: [.atomic, protection])
        }
    }

    static func load(_ name: String) -> JSONValue? {
        if let hit = memory.object(forKey: name as NSString) { return hit.value }
        guard let url = file(name),
              let data = try? Data(contentsOf: url),
              let value = try? decoded(data) else { return nil }
        let date = (try? FileManager.default.attributesOfItem(atPath: url.path)[.modificationDate] as? Date) ?? Date()
        memory.setObject(Entry(value: value, savedAt: date), forKey: name as NSString)
        return value
    }

    static func savedAt(_ name: String) -> Date? {
        if let hit = memory.object(forKey: name as NSString) { return hit.savedAt }
        return file(name).flatMap { try? FileManager.default.attributesOfItem(atPath: $0.path)[.modificationDate] as? Date }
    }

    /// Keeps the newest copies and lets the rest go.
    static func prune(keep: Int = conversations) {
        queue.async {
            guard let folder, let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
            let copies = files.filter { $0.lastPathComponent.hasPrefix("m-") }
            guard copies.count > keep else { return }
            let dated = copies.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast) }
            for (file, _) in dated.sorted(by: { $0.1 > $1.1 }).dropFirst(keep) {
                let stem = file.deletingPathExtension().lastPathComponent
                memory.removeObject(forKey: stem as NSString)
                try? FileManager.default.removeItem(at: file)
            }
        }
    }

    static func clear() {
        memory.removeAllObjects()
        queue.sync { if let folder { try? FileManager.default.removeItem(at: folder) } }
    }

    /// Drops the RAM copy without touching disk (for cold-read verification).
    static func clearMemory() {
        memory.removeAllObjects()
    }

    /// Waits for saves already asked for.
    static func settle() { queue.sync {} }

    private static func encoded(_ value: JSONValue) throws -> Data {
        lock.lock()
        defer { lock.unlock() }
        return try encoder.encode(value)
    }

    private static func decoded(_ data: Data) throws -> JSONValue {
        lock.lock()
        defer { lock.unlock() }
        return try decoder.decode(JSONValue.self, from: data)
    }
}
