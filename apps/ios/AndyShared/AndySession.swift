import Foundation
import Security

struct AndySavedSession: Codable, Equatable {
    let server: String
    let token: String
}

/// The device token, readable by the app and its widget. Both are signed with
/// the same keychain group, so a new item lands there by default. A session
/// saved by an earlier version sits in the app's own group; `load` moves it.
enum AndyCredentialStore {
    private static let service = "net.lakesidegames.andy.session"
    private static let account = "owner-device"
    static let sharedGroupSuffix = ".net.lakesidegames.andy.shared"

    private static func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    @discardableResult
    static func save(server: String, token: String) -> Bool {
        guard let data = try? JSONEncoder().encode(AndySavedSession(server: server, token: token)) else { return false }
        clear()
        return add(data)
    }

    private static func add(_ data: Data) -> Bool {
        var item = baseQuery()
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    static func load() -> AndySavedSession? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let found = item as? [String: Any],
              let data = found[kSecValueData as String] as? Data,
              let session = try? JSONDecoder().decode(AndySavedSession.self, from: data) else { return nil }
        if let group = found[kSecAttrAccessGroup as String] as? String, !group.hasSuffix(sharedGroupSuffix) {
            shareExisting(data, from: group)
        }
        return session
    }

    /// Copies first and removes the old item only once the copy exists. Without
    /// the shared group the add collides with the original and nothing changes.
    private static func shareExisting(_ data: Data, from group: String) {
        guard add(data) else { return }
        var old = baseQuery()
        old[kSecAttrAccessGroup as String] = group
        SecItemDelete(old as CFDictionary)
    }

    static func clear() {
        SecItemDelete(baseQuery() as CFDictionary)
    }
}
