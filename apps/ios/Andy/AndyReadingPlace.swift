import SwiftUI

/// Where the owner was reading: a message, and how far through it.
struct AndyPlace: Equatable {
    let message: String
    /// The same point in the message and on the screen, as a share of each. A
    /// scroll view can go back to exactly that, also inside a long message.
    let anchor: CGFloat
    /// Reached from a search, so it lights up for a moment.
    var found = false

    static func anchor(top: CGFloat, height: CGFloat, viewTop: CGFloat, viewHeight: CGFloat) -> CGFloat {
        let room = viewHeight - height
        guard abs(room) > 1 else { return 0 }
        return min(2, max(-1, (top - viewTop) / room))
    }
}

/// A message somebody asked to see.
struct AndyFocus: Equatable {
    let threadID: String
    let messageID: String
    var turn = 0
}

/// The reading place of each conversation. It changes while scrolling, so it
/// lives apart from the store and never redraws anything.
@MainActor
final class AndyPlaces {
    private var places: [String: AndyPlace] = [:]
    /// Measured inside the conversation, not on the screen, so scrolling and the panel sliding over it change nothing here.
    var rows: [String: CGRect] = [:]
    /// How tall everything drawn is.
    var height: CGFloat = 0
    static let space = "andy-conversation"
    /// Where the messages begin on screen, under the header.
    var viewTop: CGFloat = 0
    /// Going back to a place, when the view must not follow the newest words.
    var returning = false

    subscript(threadID: String) -> AndyPlace? { places[threadID] }

    func set(_ threadID: String, _ place: AndyPlace?) { places[threadID] = place }

    func move(from old: String, to new: String) { places[new] = places.removeValue(forKey: old) }

    /// Remembers the first message on screen, or forgets the place at the end of the conversation.
    func note(_ threadID: String, messages: [String], viewBottom: CGFloat, gap: CGFloat, top: CGFloat = 0) {
        guard gap >= 40 else { return set(threadID, nil) }
        let height = viewBottom - viewTop
        let visible = messages.compactMap { id in rows[id].map { (id, $0.offsetBy(dx: 0, dy: top)) } }.filter { $0.1.maxY > viewTop + 1 }
        guard height > 0, let first = visible.min(by: { $0.1.minY < $1.1.minY }) else { return }
        set(threadID, AndyPlace(message: first.0, anchor: AndyPlace.anchor(top: first.1.minY, height: first.1.height, viewTop: viewTop, viewHeight: height)))
    }

    func clear() {
        places = [:]
        rows = [:]
    }
}

/// Tells where a message is on screen, and lights it when it was searched for.
struct AndyPlaceMark: ViewModifier {
    let id: String
    let places: AndyPlaces
    let found: Bool

    func body(content: Content) -> some View {
        content
            .background {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(AndyTheme.accent.opacity(found ? 0.16 : 0))
                    .padding(-10)
                    .animation(.easeInOut(duration: 0.35), value: found)
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(AndyPlaces.space)).integral } action: { places.rows[id] = $0 }
            .onDisappear { places.rows[id] = nil }
    }
}

/// Opens a conversation where it was left, or at the message that was searched for.
struct AndyReturnToPlace: ViewModifier {
    @EnvironmentObject private var store: AndyStore
    let threadID: String
    let messages: [String]
    let proxy: ScrollViewProxy
    @Binding var pinned: Bool
    @State private var target: AndyPlace?

    func body(content: Content) -> some View {
        content
            .onAppear {
                target = store.places[threadID]
                go()
            }
            .onChange(of: store.focus) { _, focus in
                guard focus?.threadID == threadID else { return }
                target = store.places[threadID]
                go()
            }
            // The message can be further up than what is loaded so far.
            .onChange(of: messages) { _, _ in go() }
    }

    private func go() {
        guard let place = target, messages.contains(place.message) else { return }
        target = nil
        pinned = false
        store.places.returning = true
        jump(place)
        Task {
            // Rows above are only measured once they are drawn, so the first jump can land a little off.
            for wait in [40, 160] {
                try? await Task.sleep(for: .milliseconds(wait))
                jump(place)
            }
            try? await Task.sleep(for: .milliseconds(120))
            store.places.returning = false
            if place.found { store.light(place.message) }
        }
    }

    private func jump(_ place: AndyPlace) {
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) { proxy.scrollTo(place.message, anchor: UnitPoint(x: 0.5, y: place.anchor)) }
    }
}
