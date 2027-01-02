import SwiftUI

/// Which open chats the row holds, and in what order.
enum AndyRailOrder {
    static let recent = 7

    /// The main chat first, then the pinned ones in their order, then what Andy is working on, then the ones used last. `held` is the order already on
    /// screen: a chat never changes place under a finger, and a new one joins at the end.
    static func ids(_ threads: [AndyThread], current: String, active: Set<String>, held: [String], pinned: [String] = []) -> [String] {
        let open = threads.filter { !$0.archived || $0.id == current }
        let latest = open.sorted { $0.updatedAt > $1.updatedAt }.prefix(recent).map(\.id)
        let wanted = open.filter { $0.main || $0.id == current || active.contains($0.id) }.map(\.id)
        let member = Set(latest).union(wanted)
        let known = Set(open.map(\.id)), main = open.filter(\.main).map(\.id)
        let mains = main + pinned.filter { known.contains($0) && !main.contains($0) }
        let kept = held.filter { member.contains($0) && !mains.contains($0) }
        let placed = Set(kept).union(mains)
        let joining = open.filter { member.contains($0.id) && !placed.contains($0.id) }
            .sorted { a, b in
                let first = active.contains(a.id), second = active.contains(b.id)
                return first != second ? first : a.updatedAt > b.updatedAt
            }
        return mains + kept + joining.map(\.id)
    }
}

/// Stops with one chat in the middle, however hard it was thrown.
private struct AndyRailStop: ScrollTargetBehavior {
    let middles: [CGFloat]

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        let half = context.containerSize.width / 2
        let aim = target.rect.minX + half
        guard let nearest = middles.min(by: { abs($0 - aim) < abs($1 - aim) }) else { return }
        target.rect.origin.x = max(0, nearest - half)
    }
}

/// The open chats. Drag it and the chat in the middle opens when it stops, or tap one.
struct AndyRail: View {
    @EnvironmentObject private var store: AndyStore
    let current: String
    @State private var middle: String?
    @State private var widths: [String: CGFloat] = [:]
    @State private var width: CGFloat = 0
    @State private var opening: Task<Void, Never>?
    @State private var moving = false

    private static let gap: CGFloat = 7

    /// Starts on the open chat, so a rebuilt row does not jump to find it.
    init(current: String) {
        self.current = current
        _middle = State(initialValue: current)
    }

    var body: some View {
        let chats = store.railThreads(current: current)
        if chats.count > 1 {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Self.gap) {
                    ForEach(chats) { chip($0) }
                }
                .scrollTargetLayout()
                .padding(.leading, inset(chats.first))
                .padding(.trailing, inset(chats.last))
            }
            .scrollPosition(id: $middle, anchor: .center)
            .scrollTargetBehavior(AndyRailStop(middles: middles(chats)))
            .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { width = $0 }
            .onAppear {
                // Each conversation draws its own row, so sizes are kept between them.
                widths = store.railWidths
                middle = current
            }
            .onChange(of: middle) { old, now in passed(from: old, to: now) }
            .modifier(AndyRailMoving { now in
                moving = now
                if now { opening?.cancel() } else { settle(on: middle) }
            })
            .onDisappear { opening?.cancel() }
            .accessibilityIdentifier("andy-rail")
        }
    }

    private func inset(_ thread: AndyThread?) -> CGFloat {
        max(16, (width - (thread.flatMap { widths[$0.id] } ?? 120)) / 2)
    }

    private func middles(_ chats: [AndyThread]) -> [CGFloat] {
        var edge = inset(chats.first)
        return chats.map { chat in
            let size = widths[chat.id] ?? 120
            defer { edge += size + Self.gap }
            return edge + size / 2
        }
    }

    /// Each chat that slides through ticks. Only the one it stops on is opened, so a long throw loads one chat, not ten.
    private func passed(from old: String?, to now: String?) {
        opening?.cancel()
        guard let now, old != nil, now != current else { return }
        AndyHaptics.tick()
        if !moving { settle(on: now) }
    }

    /// Opening a chat redraws the screen, which would drop a finger still on the
    /// row, so it waits until the row is at rest.
    private func settle(on now: String?) {
        opening?.cancel()
        guard let now, now != current else { return }
        opening = Task { [store] in
            try? await Task.sleep(for: .milliseconds(140))
            guard !Task.isCancelled else { return }
            store.openThread(now, fromRail: true)
        }
    }

    private func chip(_ item: AndyThread) -> some View {
        let on = item.id == (middle ?? current)
        let state = store.activeRun(in: item.id)?.status
        // Everything that waits for an answer is listed in the main chat, so it carries the number.
        let asking = item.main && !on ? store.deskNow.needs.count : 0
        return Button {
            AndyHaptics.light()
            opening?.cancel()
            store.openThread(item.id, fromRail: true)
        } label: {
            HStack(spacing: 7) {
                Circle().fill(state == .waiting || asking > 0 ? AndyTheme.warning : state != nil ? AndyTheme.accent : AndyTheme.border).frame(width: 7, height: 7)
                Text(item.title).lineLimit(1)
                if asking > 0 { Text("\(asking)").fontWeight(.semibold).monospacedDigit().foregroundStyle(AndyTheme.warning).accessibilityLabel("\(asking) \(asking == 1 ? "needs" : "need") you") }
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(on ? AndyTheme.text : AndyTheme.muted)
            .padding(.horizontal, 13)
            .frame(maxWidth: 190)
            .frame(height: 35)
            .andyFlat(radius: 18)
            .overlay {
                if on { Capsule().fill(AndyTheme.text.opacity(0.09)).allowsHitTesting(false) }
            }
            .overlay {
                if on { Capsule().strokeBorder(AndyTheme.text.opacity(0.45), lineWidth: 1).allowsHitTesting(false) }
            }
        }
        .buttonStyle(AndyPress(depth: 0.95))
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: {
            widths[item.id] = $0
            store.railWidths[item.id] = $0
        }
        .id(item.id)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("andy-rail-\(item.id)")
    }
}

/// Says when the row is being dragged or is still gliding. Older phones cannot
/// tell, and keep the short pause alone.
private struct AndyRailMoving: ViewModifier {
    let changed: (Bool) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in changed(phase != .idle) }
        } else {
            content
        }
    }
}
