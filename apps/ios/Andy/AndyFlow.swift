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
        raw = text
        target = Array(text)
        guard task == nil else { return }
        task = Task { [weak self] in
            var quiet = 0
            while quiet < 8, !Task.isCancelled {
                guard let self else { return }
                if self.advance() { quiet = 0 } else { quiet += 1 }
                try? await Task.sleep(for: .milliseconds(28))
            }
            self?.flowing = false
            self?.task = nil
        }
    }

    private func advance() -> Bool {
        guard count < target.count else { return false }
        count += AndyPace.step(waiting: target.count - count)
        shown = String(target[0..<count])
        if !flowing { flowing = true }
        return true
    }

    deinit { task?.cancel() }
}

struct AndyReplyText: View {
    let text: String
    let streaming: Bool
    let onChoose: ((String) -> Void)?
    @StateObject private var pacer: AndyPacer

    init(text: String, streaming: Bool, onChoose: ((String) -> Void)?) {
        self.text = text
        self.streaming = streaming
        self.onChoose = onChoose
        _pacer = StateObject(wrappedValue: AndyPacer(text, streaming: streaming))
    }

    var body: some View {
        let words = pacer.live ? pacer.shown : text
        AndyMarkdown(
            text: words,
            streaming: streaming || words != text,
            soft: pacer.flowing,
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
            withAnimation(.spring(duration: 0.5, bounce: 0.5)) { popped = true }
        }
    }
}

/// Keeps the end of the conversation in view until the owner scrolls away.
struct AndyScrollWatch: ViewModifier {
    let gap: (CGFloat) -> Void
    let touching: (Bool) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .onScrollGeometryChange(for: CGFloat.self) { area in
                    (area.contentSize.height + area.contentInsets.bottom - area.containerSize.height - area.contentOffset.y).rounded()
                } action: { _, value in gap(value) }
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
    var gap: CGFloat = 0
}
