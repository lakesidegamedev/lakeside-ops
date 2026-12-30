import Foundation
import LakesideCore

/// The last overview and recent conversations, so the app opens on them instead
/// of waiting for the network. Encrypted while the phone is locked, never
/// backed up, and deleted on sign out.
enum AndyCache {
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
            try? data.write(to: file, options: [.atomic, .completeFileProtection])
        }
    }

    static func load(_ name: String) -> JSONValue? {
        file(name).flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }
    }

    static func clear() {
        queue.sync { if let folder { try? FileManager.default.removeItem(at: folder) } }
    }
}
