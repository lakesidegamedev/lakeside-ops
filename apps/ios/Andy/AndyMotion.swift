import SwiftUI
import UIKit

/// Every movement in the app is one of these. A new screen picks a name here
/// instead of its own numbers, so buttons, cards and pages feel like one thing.
/// With Reduce Motion on, each of them becomes the same short fade.
@MainActor
extension AndyMotion {
    static var calm: Bool { UIAccessibility.isReduceMotionEnabled }
    /// The owner asked the phone to spare its battery.
    static var saving: Bool { ProcessInfo.processInfo.isLowPowerModeEnabled }
    /// The most frames a second anything here draws by itself.
    static var frameRate: Int { saving ? 20 : 30 }

    static var fade: Animation { .easeOut(duration: 0.2) }
    /// Under a finger.
    static var press: Animation { feel(.spring(duration: 0.24, bounce: 0.12)) }
    /// Something small opens, closes or swaps in place.
    static var quick: Animation { feel(.spring(duration: 0.3, bounce: 0.06)) }
    /// Cards, rows and pages finding their place.
    static var settle: Animation { feel(.spring(duration: 0.42, bounce: 0.1)) }
    /// Something new comes in, or a conversation opens.
    static var arrive: Animation { feel(.spring(duration: 0.52, bounce: 0.14)) }
    /// A tick, a landing. The only one with a real bounce.
    static var pop: Animation { feel(.spring(duration: 0.45, bounce: 0.34)) }
    /// Light and numbers, which never bounce.
    static var drift: Animation { feel(.smooth(duration: 0.75)) }
    /// A drawing filling itself in.
    static var draw: Animation { feel(.spring(duration: 1.05, bounce: 0.1)) }
    /// The view keeping up with words as they are written.
    static var follow: Animation { .smooth(duration: 0.2) }

    private static func feel(_ motion: Animation) -> Animation { calm ? fade : motion }
}

@MainActor
extension AnyTransition {
    /// Up from just below its place.
    static var andyRise: AnyTransition {
        AndyMotion.calm ? .opacity : .asymmetric(
            insertion: .offset(y: 14).combined(with: .scale(scale: 0.97, anchor: .bottom)).combined(with: .opacity),
            removal: .scale(scale: 0.97, anchor: .bottom).combined(with: .opacity)
        )
    }

    /// Down from the top edge.
    static var andyDrop: AnyTransition {
        AndyMotion.calm ? .opacity : .offset(y: -22).combined(with: .scale(scale: 0.96, anchor: .top)).combined(with: .opacity)
    }

    static var andyPop: AnyTransition {
        AndyMotion.calm ? .opacity : .scale(scale: 0.8).combined(with: .opacity)
    }

    /// A conversation opens out of the place that was tapped, and falls back a little when it is left.
    static func andyOpen(from anchor: UnitPoint) -> AnyTransition {
        AndyMotion.calm ? .opacity : .asymmetric(
            insertion: .scale(scale: 0.94, anchor: anchor).combined(with: .opacity.animation(AndyMotion.fade)),
            removal: .scale(scale: 0.98).combined(with: .opacity.animation(AndyMotion.fade))
        )
    }
}

/// The one way anything answers a finger. Glass on iOS 26 already bends by
/// itself, so there it only dims.
struct AndyPress: ButtonStyle {
    var depth: CGFloat = 0.97
    var glass = false
    /// Remembers where the button is, so the conversation it opens can grow out of it.
    var opens = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.andyDrawer) private var drawer

    func makeBody(configuration: Configuration) -> some View {
        let down = configuration.isPressed
        configuration.label
            .background {
                if opens, down {
                    GeometryReader { area in
                        Color.clear.onAppear { drawer?.bloom.lift(area.frame(in: .global)) }
                    }
                }
            }
            .scaleEffect(down ? shrink : 1)
            .opacity(!enabled ? 0.45 : down ? 0.82 : 1)
            .animation(AndyMotion.press, value: down)
    }

    private var shrink: CGFloat {
        if AndyMotion.calm { return 1 }
        if glass, #available(iOS 26.0, *) { return 1 }
        return depth
    }
}

private struct AndyRestingKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// True while a view is mounted but nobody can see it. Anything that moves by itself stops.
    var andyResting: Bool {
        get { self[AndyRestingKey.self] }
        set { self[AndyRestingKey.self] = newValue }
    }
}

/// The light a tapped row leaves behind as its conversation opens.
@MainActor
final class AndyBloom: ObservableObject {
    struct Flight: Equatable {
        let turn: Int
        let from: CGRect
    }

    @Published private(set) var flight: Flight?
    private var lifted: (place: CGRect, at: Date)?
    private var used = false
    private var turn = 0

    func lift(_ place: CGRect) {
        lifted = (place, Date())
        used = false
    }

    /// Where the last tap was, if it was only just now.
    private var fresh: CGRect? { lifted.flatMap { Date().timeIntervalSince($0.at) < 1 ? $0.place : nil } }

    func anchor(in height: CGFloat) -> UnitPoint {
        guard let fresh, height > 0 else { return .center }
        return UnitPoint(x: 0.5, y: min(1, max(0, fresh.midY / height)))
    }

    func open() {
        guard !used, let fresh, !AndyMotion.calm, !AndyMotion.frozen else { return }
        used = true
        turn += 1
        flight = Flight(turn: turn, from: fresh)
    }

    func end(_ done: Int) {
        if flight?.turn == done { flight = nil }
    }
}

struct AndyBloomLayer: View {
    @ObservedObject var bloom: AndyBloom

    var body: some View {
        GeometryReader { area in
            if let flight = bloom.flight {
                AndyBloomShape(from: flight.from, to: CGRect(origin: .zero, size: area.size)) { bloom.end(flight.turn) }.id(flight.turn)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct AndyBloomShape: View {
    let from: CGRect
    let to: CGRect
    let done: () -> Void
    @State private var grown = false

    var body: some View {
        let place = grown ? to : from
        let shape = RoundedRectangle(cornerRadius: grown ? 48 : 26, style: .continuous)
        shape.fill(AndyTheme.surface)
            .overlay(shape.strokeBorder(AndyEdge.light, lineWidth: 0.8))
            .frame(width: place.width, height: place.height)
            .position(x: place.midX, y: place.midY)
            .opacity(grown ? 0 : 1)
            .onAppear {
                withAnimation(AndyMotion.arrive) { grown = true } completion: { done() }
            }
    }
}
