import SwiftUI

/// Conversations kept at the top of the list on this phone.
struct AndyPins: Equatable {
    static let limit = 12
    private static let key = "andy-pins"
    private(set) var ids: [String] = []

    static func load(_ defaults: UserDefaults = .standard) -> AndyPins { AndyPins(ids: defaults.stringArray(forKey: key) ?? []) }

    func save(_ defaults: UserDefaults = .standard) {
        if ids.isEmpty { defaults.removeObject(forKey: Self.key) } else { defaults.set(ids, forKey: Self.key) }
    }

    func contains(_ id: String) -> Bool { ids.contains(id) }

    /// False when there is no room for another.
    @discardableResult
    mutating func toggle(_ id: String) -> Bool {
        if let index = ids.firstIndex(of: id) {
            ids.remove(at: index)
            return true
        }
        guard ids.count < Self.limit else { return false }
        ids.insert(id, at: 0)
        return true
    }

    mutating func remove(_ id: String) { ids.removeAll { $0 == id } }

    /// Pinned first, the latest pin on top, and the rest in the order they came.
    func sorted(_ threads: [AndyThread]) -> [AndyThread] {
        guard !ids.isEmpty else { return threads }
        let pinned = ids.compactMap { id in threads.first { $0.id == id } }
        return pinned + threads.filter { !ids.contains($0.id) }
    }
}

/// Pin, rename and archive, for the long press on a conversation.
struct AndyThreadChoices: View {
    let thread: AndyThread
    let store: AndyStore

    var body: some View {
        if !thread.main {
            let pinned = store.pins.contains(thread.id)
            Button(pinned ? "Unpin" : "Pin to top", systemImage: pinned ? "pin.slash" : "pin") { store.togglePin(thread.id) }
        }
        Button("Rename", systemImage: "pencil") { store.renaming = thread }
    }
}

/// Asks for the new name of a conversation.
struct AndyRenaming: ViewModifier {
    @EnvironmentObject private var store: AndyStore
    @State private var name = ""

    func body(content: Content) -> some View {
        content
            .onChange(of: store.renaming?.id) { _, id in
                if id != nil { name = store.renaming?.title ?? "" }
            }
            .alert("Rename", isPresented: Binding(get: { store.renaming != nil }, set: { if !$0 { store.renaming = nil } }), presenting: store.renaming) { thread in
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Save") {
                    let title = name
                    Task { await store.renameThread(thread.id, title: title) }
                }
            }
    }
}
