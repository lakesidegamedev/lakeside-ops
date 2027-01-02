import SwiftUI

/// Lets a reply out at a steady pace. The network delivers text in lumps; this
/// spreads each lump over the next few frames so words flow onto the screen.
@MainActor
final class AndyPacer: ObservableObject {
    @Published private(set) var shown: String
    /// True while words are arriving, when the newest ones are still fading in.
    @Published private(set) var flowing = false
    /// Set for a reply that was watched as it arrived. Older ones never animate.
    let live: Bool
    private var raw = ""
    private var target: [Character] = []
    private var count = 0
    private var task: Task<Void, Never>?

    init(_ text: String, streaming: Bool) {
        live = streaming && !AndyMotion.frozen
        // Opening a conversation part way through shows what is already there.
        let start = streaming && text.count <= 160 && !AndyMotion.frozen ? "" : text
        shown = start
        raw = start
        target = Array(start)
        count = target.count
    }

    func feed(_ text: String) {
        guard live, text != raw else { return }
        guard text.hasPrefix(raw), !UIAccessibility.isReduceMotionEnabled else {
            raw = text
            target = Array(text)
            count = target.count
            shown = text
            return
        }
        let added = text.dropFirst(raw.count)
        raw = text
        target.append(contentsOf: added)
        guard task == nil else { return }
        task = Task { [weak self] in
            var quiet = 0
            while quiet < 3, !Task.isCancelled {
                guard let self else { return }
                if self.advance() { quiet = 0 } else { quiet += 1 }
                // At most about twelve redraws a second.
                try? await Task.sleep(for: .milliseconds(AndyMotion.saving ? 125 : 85))
            }
            self?.flowing = false
            self?.task = nil
        }
    }

    private func advance() -> Bool {
        guard count < target.count else { return false }
        let start = count
        // Three steps at once: a third of the redraws, the same speed.
        for _ in 0..<3 { count += AndyPace.step(waiting: target.count - count) }
        shown.append(contentsOf: target[start..<count])
        if !flowing { flowing = true }
        return true
    }

    deinit { task?.cancel() }
}

/// A reply that may still be growing. It watches its own words, nothing else.
struct AndyLiveReply: View {
    @ObservedObject var words: AndyLiveText
    let names: [AndyName]
    let onChoose: ((String) -> Void)?

    var body: some View {
        AndyReplyText(text: words.text, streaming: true, names: names, onChoose: onChoose)
    }
}

/// Says when the words grow.
struct AndyFollowWords: View {
    @ObservedObject var words: AndyLiveText
    let grew: () -> Void

    var body: some View {
        Color.clear.frame(width: 0, height: 0).onChange(of: words.text) { _, _ in grew() }
    }
}

struct AndyReplyText: View {
    let text: String
    let streaming: Bool
    let names: [AndyName]
    let onChoose: ((String) -> Void)?
    @StateObject private var pacer: AndyPacer

    init(text: String, streaming: Bool, names: [AndyName] = [], onChoose: ((String) -> Void)?) {
        self.text = text
        self.streaming = streaming
        self.names = names
        self.onChoose = onChoose
        _pacer = StateObject(wrappedValue: AndyPacer(text, streaming: streaming))
    }

    var body: some View {
        let words = pacer.live ? pacer.shown : text
        AndyMarkdown(
            text: words,
            streaming: streaming || words != text,
            soft: pacer.flowing,
            names: words == text ? names : [],
            onChoose: words == text ? onChoose : nil
        )
        .onChange(of: text, initial: true) { _, next in pacer.feed(next) }
    }
}

/// One finished step. A new one arrives with a small pop and a ring of light.
struct AndyStepLine: View {
    let row: AndyStepRow
    var live = false
    @State private var popped = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var animates: Bool { live && !reduceMotion && !AndyMotion.frozen }
    private var tint: Color { row.state == .failed ? AndyTheme.warning : AndyTheme.accent }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: row.state == .failed ? "arrow.uturn.forward" : row.state == .stopped ? "minus" : "checkmark")
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(tint)
                .scaleEffect(popped || !animates ? 1 : 0.1)
                .frame(width: 17)
                .background {
                    if animates {
                        Circle().stroke(tint, lineWidth: 1.4).frame(width: 17, height: 17)
                            .scaleEffect(popped ? 1.7 : 0.4)
                            .opacity(popped ? 0 : 0.8)
                    }
                }
            Text(row.text).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
            if row.count > 1 {
                Text("\(row.count) times").font(.caption).monospacedDigit().foregroundStyle(AndyTheme.muted)
                    .contentTransition(.numericText())
            }
        }
        .accessibilityElement(children: .combine)
        .onAppear {
            guard animates else { return }
            withAnimation(AndyMotion.pop) { popped = true }
        }
    }
}

/// Keeps the end of the conversation in view until the owner scrolls away.
struct AndyScrollWatch: ViewModifier {
    let touching: (Bool) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .onScrollPhaseChange { _, phase in
                    touching(phase == .tracking || phase == .interacting || phase == .decelerating)
                }
        } else {
            content
        }
    }
}

/// Changes many times a second while scrolling, so it is kept out of view state.
final class AndyScrollMemory {
    var touching = false
    /// A look at where the end is has been asked for and not happened yet.
    var settling = false
    /// Where the last words end and where the message box begins, on screen.
    var end: CGFloat = 0
    var box: CGFloat = 0
    var gap: CGFloat { end - box }
    var opened = Date()

    /// Letting go of the end takes more than coming back to it, so a small change in size never flips it back and forth.
    static func near(gap: CGFloat, touching: Bool, pinned: Bool) -> Bool { gap < (touching && pinned ? 90 : 40) }

    /// New words are followed smoothly. Opening a chat, or its history arriving, goes straight to the end.
    func glides(at now: Date = Date()) -> Bool { gap < 500 && now.timeIntervalSince(opened) > 1.5 }
}

/// How much of a conversation is drawn. All of it is measured, so a long one starts with its newest part.
enum AndyWindow {
    static let size = 40

    /// The index of the first message to draw: never later than the one already on top, or one somebody asked to see.
    static func start(_ ids: [String], oldest: String?, wanted: String?) -> Int {
        var start = oldest.flatMap { ids.firstIndex(of: $0) } ?? max(0, ids.count - size)
        if let wanted, let index = ids.firstIndex(of: wanted) { start = min(start, max(0, index - 5)) }
        return start
    }
}

/// A message just sent leaves the box and springs up into place.
struct AndyLaunchUp: ViewModifier {
    let on: Bool
    let at: Date
    @State private var landed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var flies: Bool { on && !reduceMotion && !AndyMotion.frozen && Date().timeIntervalSince(at) < 0.35 }

    func body(content: Content) -> some View {
        content
            .scaleEffect(landed ? 1 : 0.94, anchor: .bottomTrailing)
            .offset(y: landed ? 0 : 46)
            .opacity(landed ? 1 : 0)
            .onAppear {
                guard !landed else { return }
                if flies { withAnimation(AndyMotion.arrive) { landed = true } } else { landed = true }
            }
    }
}

private struct AndyDrawnKey: EnvironmentKey { static let defaultValue = true }
private struct AndyAnswerKey: EnvironmentKey { static let defaultValue: String? = nil }

extension EnvironmentValues {
    /// What the owner said back to this reply, so its question can show the choice.
    var andyAnswer: String? {
        get { self[AndyAnswerKey.self] }
        set { self[AndyAnswerKey.self] = newValue }
    }

    /// False until a card has arrived, so what is on it can draw itself then.
    var andyDrawn: Bool {
        get { self[AndyDrawnKey.self] }
        set { self[AndyDrawnKey.self] = newValue }
    }
}

/// Cards rise into place one after another the first time they are seen.
struct AndyArrive: ViewModifier {
    let index: Int
    var visible = true
    @State private var here = AndyMotion.frozen
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .environment(\.andyDrawn, here)
            .opacity(here ? 1 : 0)
            .scaleEffect(here || reduceMotion ? 1 : 0.97, anchor: .top)
            .offset(y: here || reduceMotion ? 0 : 16)
            .onChange(of: visible, initial: true) { _, now in
                guard now, !here else { return }
                withAnimation(AndyMotion.arrive.delay(Double(min(index, 8)) * 0.035)) { here = true }
            }
    }
}

/// A band of light crossing a card when its numbers change.
struct AndySheen: View {
    let trigger: Date?
    let tint: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if !reduceMotion, !AndyMotion.frozen {
            GeometryReader { area in
                LinearGradient(colors: [.clear, tint.opacity(0.10), .white.opacity(0.20), tint.opacity(0.10), .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(width: 130, height: area.size.height * 1.6)
                    .rotationEffect(.degrees(16))
                    .offset(y: -area.size.height * 0.3)
                    .keyframeAnimator(initialValue: CGFloat(-190), trigger: trigger) { band, x in
                        band.offset(x: x)
                    } keyframes: { _ in
                        MoveKeyframe(-190)
                        CubicKeyframe(area.size.width + 190, duration: 1.05)
                    }
            }
            .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

/// The newest point on a live chart, sending out a slow ripple.
struct AndyPulse: View {
    let tint: Color
    @State private var out = false
    @Environment(\.andyResting) private var resting

    var body: some View {
        ripple.id(resting)
    }

    private var ripple: some View {
        ZStack {
            Circle().fill(tint.opacity(out ? 0 : 0.5)).frame(width: 9, height: 9).scaleEffect(out ? 3.1 : 1)
            Circle().fill(tint).frame(width: 8, height: 8)
            Circle().fill(.white.opacity(0.85)).frame(width: 3, height: 3)
        }
        .onAppear {
            out = false
            guard !resting, !AndyMotion.calm, !AndyMotion.saving, !AndyMotion.frozen else { return }
            // A few ripples to draw the eye, then still.
            withAnimation(.easeOut(duration: 1.9).repeatCount(3, autoreverses: false)) { out = true }
        }
        .accessibilityHidden(true)
    }
}
