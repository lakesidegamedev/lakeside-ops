import SwiftUI

/// How much a card has to say for itself.
enum AndyUrgency: String {
    case calm, failed, decision
}

/// The cards the owner has put away. One stays away until it newly fails or
/// needs a decision, across launches too.
struct AndyHiddenCards: Equatable {
    private static let key = "andy-hidden-cards"
    private static let most = 300

    /// Oldest first. Each entry is a card and how urgent it was when last seen.
    private var entries: [[String]] = []

    var isEmpty: Bool { entries.isEmpty }
    var ids: [String] { entries.compactMap(\.first) }

    private func index(_ id: String) -> Int? { entries.firstIndex { $0.first == id } }

    /// A card that waits for a decision is never away.
    func hides(_ id: String, _ urgency: AndyUrgency) -> Bool {
        guard urgency != .decision, let at = index(id) else { return false }
        return urgency == .calm || entries[at].last == urgency.rawValue
    }

    mutating func hide(_ id: String, _ urgency: AndyUrgency) {
        guard urgency != .decision else { return }
        if let at = index(id) { entries.remove(at: at) }
        entries.append([id, urgency.rawValue])
        if entries.count > Self.most { entries.removeFirst(entries.count - Self.most) }
    }

    /// Called as a hidden card changes. Something new to say brings it back for
    /// good; a failure that has passed means the next one is new again.
    mutating func saw(_ id: String, _ urgency: AndyUrgency) {
        guard let at = index(id) else { return }
        if !hides(id, urgency) {
            entries.remove(at: at)
        } else {
            entries[at] = [id, urgency.rawValue]
        }
    }

    static func load(_ defaults: UserDefaults = .standard) -> AndyHiddenCards {
        var cards = AndyHiddenCards()
        cards.entries = (defaults.array(forKey: key) as? [[String]] ?? []).filter { $0.count == 2 }
        return cards
    }

    func save(_ defaults: UserDefaults = .standard) { defaults.set(entries, forKey: Self.key) }
}

/// Lets a card be pushed off to the left. Up and down still scrolls.
struct AndyTuck: ViewModifier {
    /// Nil for a card that has to stay.
    let hide: (() -> Void)?
    private static let far: CGFloat = 90
    @GestureState private var pulled: CGFloat = 0

    private static func pull(_ drag: CGSize) -> CGFloat {
        abs(drag.width) > abs(drag.height) * 1.5 ? min(0, drag.width) : 0
    }

    func body(content: Content) -> some View {
        if let hide {
            content
                .offset(x: pulled)
                .opacity(1 - min(0.6, -pulled / 200))
                .simultaneousGesture(
                    DragGesture(minimumDistance: 24)
                        .updating($pulled) { value, state, _ in state = Self.pull(value.translation) }
                        .onEnded { value in
                            guard Self.pull(value.translation) < -Self.far else { return }
                            AndyHaptics.light()
                            withAnimation(AndyMotion.quick) { hide() }
                        }
                )
                .accessibilityAction(named: "Hide") { hide() }
        } else {
            content
        }
    }
}

/// The cross at the end of a card's line.
struct AndyHideButton: View {
    let identifier: String
    let hide: () -> Void

    var body: some View {
        Button {
            AndyHaptics.light()
            withAnimation(AndyMotion.quick) { hide() }
        } label: {
            Image(systemName: "xmark").font(.caption2.weight(.semibold)).foregroundStyle(AndyTheme.muted)
                .frame(width: 36, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel("Hide")
        .accessibilityIdentifier(identifier)
    }
}

/// The work in hand, one line for each stretch of steps. A new step changes the
/// words on the line and nothing else.
struct AndyLiveSteps: View {
    let steps: [AndyProgressStep]
    /// The owner put the step lines away. What Andy said along the way stays.
    let hidden: Bool
    let hide: (() -> Void)?
    @State private var open: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(AndyStepPart.parts(AndyStepRow.rows(steps))) { part in
                VStack(alignment: .leading, spacing: 8) {
                    if let words = part.words {
                        AndyMarkdown(text: words.text, names: words.said ?? []).transition(.identity)
                    }
                    if !hidden, let last = part.steps.last {
                        line(part, last)
                        if open.contains(part.id) {
                            VStack(alignment: .leading, spacing: 7) {
                                ForEach(part.steps) { AndyStepLine(row: $0) }
                            }
                        }
                    }
                }
            }
        }
    }

    private func line(_ part: AndyStepPart, _ last: AndyStepRow) -> some View {
        let count = part.steps.reduce(0) { $0 + $1.count }
        let expanded = open.contains(part.id)
        return HStack(spacing: 4) {
            Button {
                withAnimation(AndyMotion.quick) {
                    if expanded { open.remove(part.id) } else { open.insert(part.id) }
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: last.state == .failed ? "arrow.uturn.forward" : last.state == .stopped ? "minus" : "checkmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(last.state == .failed ? AndyTheme.warning : AndyTheme.accent)
                        .frame(width: 17)
                    Text(last.text).lineLimit(1)
                    Spacer(minLength: 6)
                    Text("\(count) \(count == 1 ? "step" : "steps")").monospacedDigit().lineLimit(1).layoutPriority(1)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .font(.footnote)
                .foregroundStyle(AndyTheme.muted)
                .frame(height: 34)
                .contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            .accessibilityIdentifier("andy-live-steps")
            if let hide { AndyHideButton(identifier: "andy-live-steps-hide", hide: hide) }
        }
        .frame(height: 34)
        .modifier(AndyTuck(hide: hide))
    }
}

extension AndyApproval {
    /// What makes two requests the same thing to the owner.
    var thing: String { targetURL.map { $0.absoluteString + " " + smart.headline } ?? id }
}

/// What needs the owner, held still. News shows at once; something that drops
/// out of sight stays for a while, because it is often back a moment later.
struct AndySteadyNeeds {
    static let hold: TimeInterval = 20
    private(set) var items: [AndyApproval] = []
    private var goneSince: [String: Date] = [:]

    /// When the next missing one is due to leave.
    var nextDrop: Date? { goneSince.values.min()?.addingTimeInterval(Self.hold) }

    /// `answered` are the ids known to be decided. Those leave at once.
    mutating func look(pending: [AndyApproval], answered: Set<String>, now: Date) {
        var current: [String: AndyApproval] = [:]
        var order: [String] = []
        for approval in pending where current[approval.thing] == nil {
            current[approval.thing] = approval
            order.append(approval.thing)
        }
        var next: [AndyApproval] = []
        for item in items {
            let thing = item.thing
            if let fresh = current.removeValue(forKey: thing) {
                goneSince[thing] = nil
                next.append(fresh)
            } else if !answered.contains(item.id), now.timeIntervalSince(goneSince[thing] ?? now) < Self.hold {
                goneSince[thing] = goneSince[thing] ?? now
                next.append(item)
            } else {
                goneSince[thing] = nil
            }
        }
        // Whatever is left was not here before, and goes first.
        items = order.compactMap { current[$0] } + next
    }
}
