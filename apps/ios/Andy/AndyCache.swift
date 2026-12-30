import Foundation
import LakesideCore

/// The last overview and recent conversations, so the app opens on them instead
/// of waiting for the network. Encrypted until the phone is first unlocked after
/// a restart, never backed up, and deleted on sign out.
enum AndyCache {
    static let protection: Data.WritingOptions = .completeFileProtectionUntilFirstUserAuthentication
    /// How many conversations keep a copy of their newest messages.
    static let conversations = 40
    private static let queue = DispatchQueue(label: "andy-cache", qos: .utility)
    private static var folder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("andy-overview", isDirectory: true)
    }

    private static func file(_ name: String) -> URL? {
        guard !name.isEmpty, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else { return nil }
        return folder?.appendingPathComponent(name + ".json")
    }

    static func save(_ name: String, _ value: JSONValue) {
        queue.async {
            guard let folder, let file = file(name), let data = try? JSONEncoder().encode(value) else { return }
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: file, options: [.atomic, protection])
        }
    }

    static func load(_ name: String) -> JSONValue? {
        file(name).flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }
    }

    static func savedAt(_ name: String) -> Date? {
        file(name).flatMap { try? FileManager.default.attributesOfItem(atPath: $0.path)[.modificationDate] as? Date }
    }

    /// Keeps the newest copies and lets the rest go.
    static func prune(keep: Int = conversations) {
        queue.async {
            guard let folder, let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
            let copies = files.filter { $0.lastPathComponent.hasPrefix("m-") }
            guard copies.count > keep else { return }
            let dated = copies.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast) }
            for (file, _) in dated.sorted(by: { $0.1 > $1.1 }).dropFirst(keep) { try? FileManager.default.removeItem(at: file) }
        }
    }

    static func clear() {
        queue.sync { if let folder { try? FileManager.default.removeItem(at: folder) } }
    }

    /// Waits for saves already asked for.
    static func settle() { queue.sync {} }
}
