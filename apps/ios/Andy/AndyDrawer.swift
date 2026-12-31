import SwiftUI
import UIKit

/// A spring that starts at any speed and stops without passing its goal. Being
/// a plain formula, a finger can take over at any point along the way.
struct AndyGlide: Equatable {
    static let pace = 17.0
    let from: Double
    let to: Double
    /// Screen widths a second.
    let speed: Double

    func place(at time: Double) -> Double {
        let away = from - to
        return to + (away + (speed + Self.pace * away) * time) * exp(-Self.pace * time)
    }

    func speed(at time: Double) -> Double {
        let away = from - to
        let push = speed + Self.pace * away
        return (push - Self.pace * (away + push * time)) * exp(-Self.pace * time)
    }

    func finished(at time: Double) -> Bool {
        time > 1.5 || (abs(place(at: time) - to) < 0.0008 && abs(speed(at: time)) < 0.03)
    }

    /// Whether letting go here ends open. A flick decides by its direction, a slow drag by how far it came.
    static func lands(open progress: Double, speed: Double) -> Bool {
        if abs(speed) > 0.8 { return speed > 0 }
        return progress + speed * 0.2 > 0.5
    }
}

/// How far out the panel is. Only the few layers that move watch this, because
/// it changes on every frame.
@MainActor
final class AndyDrawerTrack: ObservableObject {
    /// 0 is away, 1 is fully out.
    @Published fileprivate(set) var progress: CGFloat = 0
    /// The size of what lies behind.
    var scale: CGFloat { AndyMotion.calm ? 1 : 1 - 0.045 * progress }
}

/// The Threads panel's place on screen. It stays built between visits, so
/// opening it is only a movement.
@MainActor
final class AndyDrawer: NSObject, ObservableObject {
    let track = AndyDrawerTrack()
    let bloom = AndyBloom()
    @Published private(set) var mounted = false
    /// Where it is, or where it is heading.
    @Published private(set) var open = false
    @Published private(set) var moving = false
    fileprivate(set) weak var host: UIView?

    private var link: CADisplayLink?
    private var glide: AndyGlide?
    private var clock = 0.0
    private var last: CFTimeInterval?
    private var dragging = false

    var showing: Bool { open || moving }
    var gliding: Bool { glide != nil }
    var size: CGSize { host?.bounds.size ?? UIScreen.main.bounds.size }

    /// Builds the panel out of sight, so the first visit is as quick as the rest.
    func warm() {
        if !mounted { mounted = true }
    }

    func go(open next: Bool) {
        guard next != open else { return }
        warm()
        open = next
        if next { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        // A finger already on it decides when it lets go.
        guard !dragging else { return }
        run(speed: 0)
    }

    fileprivate func grab() -> CGFloat {
        stop()
        warm()
        dragging = true
        if !moving { moving = true }
        return track.progress
    }

    fileprivate func drag(to progress: CGFloat) {
        let next = min(1, max(0, progress))
        if next != track.progress { track.progress = next }
    }

    fileprivate func release(open next: Bool, speed: Double) {
        dragging = false
        if next != open { open = next }
        run(speed: speed)
    }

    private func run(speed: Double) {
        stop()
        let goal: CGFloat = open ? 1 : 0
        if AndyMotion.frozen || (track.progress == goal && speed == 0) {
            track.progress = goal
            if moving { moving = false }
            return
        }
        if !moving { moving = true }
        glide = AndyGlide(from: track.progress, to: goal, speed: speed)
        let next = CADisplayLink(target: self, selector: #selector(tick))
        next.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        next.add(to: .main, forMode: .common)
        link = next
    }

    private func stop() {
        link?.invalidate()
        link = nil
        glide = nil
        clock = 0
        last = nil
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard let glide else { return stop() }
        // A busy moment slows the panel for a frame instead of making it jump.
        clock += min(1.0 / 30, last.map { link.timestamp - $0 } ?? (link.targetTimestamp - link.timestamp))
        last = link.timestamp
        if glide.finished(at: clock) {
            stop()
            track.progress = glide.to
            moving = false
        } else {
            drag(to: glide.place(at: clock))
        }
    }
}

private struct AndyDrawerKey: EnvironmentKey { static let defaultValue: AndyDrawer? = nil }
private struct AndyInPanelKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// For reaching the panel without redrawing whenever it moves.
    var andyDrawer: AndyDrawer? {
        get { self[AndyDrawerKey.self] }
        set { self[AndyDrawerKey.self] = newValue }
    }

    var andyInPanel: Bool {
        get { self[AndyInPanelKey.self] }
        set { self[AndyInPanelKey.self] = newValue }
    }
}

// MARK: - Layers

/// The conversation eases back as the panel comes over it.
struct AndyDrawerBehind: ViewModifier {
    @ObservedObject var track: AndyDrawerTrack

    func body(content: Content) -> some View {
        content
            .scaleEffect(track.scale)
            .offset(x: AndyMotion.calm ? 0 : track.progress * 24)
    }
}

/// Stops whatever moves by itself in a part of the screen that is covered.
struct AndyDrawerRest: ViewModifier {
    @ObservedObject var drawer: AndyDrawer
    /// Voice, the desktop or a sheet lies over it.
    var covered = false

    func body(content: Content) -> some View {
        content.environment(\.andyResting, covered || (drawer.open && !drawer.moving))
    }
}

struct AndyDrawerShade: View {
    @ObservedObject var track: AndyDrawerTrack
    private static let ink = AndyTheme.adaptive(0x000000, 0x181E2E, darkAlpha: 0.5, lightAlpha: 0.16)

    var body: some View {
        Self.ink.opacity(Double(track.progress)).ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// Holds the panel, out of sight until it is wanted.
struct AndyDrawerSlot: View {
    @ObservedObject var drawer: AndyDrawer
    let store: AndyStore

    var body: some View {
        if drawer.mounted {
            AndyThreadsView(store: store, drawer: drawer)
                .environment(\.andyInPanel, true)
                // The keyboard in a conversation is no reason to lay the panel out again.
                .ignoresSafeArea(drawer.open ? [] : .keyboard)
                .modifier(AndyDrawerPanel(track: drawer.track, drawer: drawer))
                .allowsHitTesting(drawer.open)
                .accessibilityHidden(!drawer.open)
                .accessibilityAction(.escape) { store.panel = nil }
        }
    }
}

private struct AndyDrawerPanel: ViewModifier {
    @ObservedObject var track: AndyDrawerTrack
    let drawer: AndyDrawer

    func body(content: Content) -> some View {
        let calm = AndyMotion.calm
        content
            .overlay { AndyDrawerEdge() }
            .offset(x: calm ? 0 : (track.progress - 1) * drawer.size.width)
            .opacity(calm ? Double(track.progress) : track.progress > 0 ? 1 : 0)
    }
}

/// A line of light down the edge of the panel, and the shade it casts.
private struct AndyDrawerEdge: View {
    var body: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
            LinearGradient(colors: [.white.opacity(0.05), .white.opacity(0.32), .white.opacity(0.05)], startPoint: .top, endPoint: .bottom).frame(width: 0.8)
        }
        .overlay(alignment: .trailing) {
            LinearGradient(colors: [.black.opacity(0.26), .clear], startPoint: .leading, endPoint: .trailing).frame(width: 30).offset(x: 30)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

// MARK: - The finger

/// Marks something that wants sideways drags for itself, like a chart being read.
private struct AndyKeepsDrag: UIViewRepresentable {
    func makeUIView(context: Context) -> AndyKeepView {
        let view = AndyKeepView()
        view.isUserInteractionEnabled = false
        AndyKeepView.all.add(view)
        return view
    }

    func updateUIView(_ view: AndyKeepView, context: Context) { view.inPanel = context.environment.andyInPanel }
}

final class AndyKeepView: UIView {
    static let all = NSHashTable<AndyKeepView>.weakObjects()
    var inPanel = false

    static func claims(_ point: CGPoint, in host: UIView, panel: Bool) -> Bool {
        all.allObjects.contains { $0.inPanel == panel && $0.window != nil && $0.window === host.window && $0.convert($0.bounds, to: host).contains(point) }
    }
}

extension View {
    func andyKeepsDrag() -> some View { background { AndyKeepsDrag().accessibilityHidden(true) } }
}

/// Lets a finger pull the panel in and push it away. It sits on the screen's own
/// view, below any sheet, and steps aside before anything that scrolls or drags.
struct AndyDrawerGrip: UIViewRepresentable {
    let drawer: AndyDrawer
    let enabled: Bool
    let commit: (Bool) -> Void

    func makeCoordinator() -> Hand { Hand(drawer: drawer) }

    func makeUIView(context: Context) -> Anchor {
        let view = Anchor()
        view.isUserInteractionEnabled = false
        let hand = context.coordinator
        view.moved = { [weak hand] window in hand?.attach(to: window) }
        return view
    }

    func updateUIView(_ view: Anchor, context: Context) {
        context.coordinator.enabled = enabled
        context.coordinator.commit = commit
    }

    static func dismantleUIView(_ view: Anchor, coordinator: Hand) { coordinator.attach(to: nil) }

    final class Anchor: UIView {
        var moved: ((UIWindow?) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            moved?(window)
        }
    }

    @MainActor
    final class Hand: NSObject, UIGestureRecognizerDelegate {
        /// This close to the side of the screen a drag is always for the panel.
        private static let edge: CGFloat = 20
        private static let closingEdge: CGFloat = 34
        private static let title: CGFloat = 56

        let drawer: AndyDrawer
        var enabled = false
        var commit: (Bool) -> Void = { _ in }
        private lazy var pan: UIPanGestureRecognizer = {
            let pan = UIPanGestureRecognizer(target: self, action: #selector(dragged))
            pan.maximumNumberOfTouches = 1
            pan.delegate = self
            return pan
        }()
        private weak var touched: UIView?
        private var start = CGPoint.zero
        private var began: TimeInterval = 0
        private var grabbed: CGFloat = 0
        private var wasOpen = false

        init(drawer: AndyDrawer) { self.drawer = drawer }

        func attach(to window: UIWindow?) {
            if pan.state == .began || pan.state == .changed { drawer.release(open: wasOpen, speed: 0) }
            pan.view?.removeGestureRecognizer(pan)
            guard let host = window?.rootViewController?.view else { return }
            host.addGestureRecognizer(pan)
            drawer.host = host
        }

        @objc private func dragged() {
            guard let host = pan.view, host.bounds.width > 0 else { return }
            let width = host.bounds.width
            switch pan.state {
            case .began:
                wasOpen = drawer.open
                grabbed = drawer.grab()
                pan.setTranslation(.zero, in: host)
                if !wasOpen { host.endEditing(true) }
            case .changed:
                drawer.drag(to: grabbed + pan.translation(in: host).x / width)
            case .ended:
                let speed = pan.velocity(in: host).x / width
                finish(open: AndyGlide.lands(open: drawer.track.progress, speed: speed), speed: speed)
            case .cancelled, .failed:
                finish(open: wasOpen, speed: 0)
            default: break
            }
        }

        private func finish(open: Bool, speed: Double) {
            if open != wasOpen { AndyHaptics.light() }
            drawer.release(open: open, speed: speed)
            commit(open)
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled, let host = gesture.view else { return false }
            touched = touch.view
            start = touch.location(in: host)
            began = touch.timestamp
            return true
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard enabled, let host = pan.view else { return false }
            let moved = pan.translation(in: host)
            let way = moved == .zero ? pan.velocity(in: host) : moved
            guard abs(way.x) > abs(way.y) * 1.4 else { return false }
            // Caught on its way in or out.
            if drawer.gliding { return true }
            // A finger that rested first is picking up a widget, a word or a menu.
            guard ProcessInfo.processInfo.systemUptime - began < 0.4 else { return false }
            return drawer.open ? way.x < 0 && closes(in: host) : way.x > 0 && opens(in: host)
        }

        /// Scrolling waits the few points it takes to see which way the finger goes.
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && other.view is UIScrollView
        }

        private func opens(in host: UIView) -> Bool {
            if start.x < Self.edge { return true }
            guard start.x < host.bounds.width * 0.5, sideways.isEmpty, !editing else { return false }
            return !AndyKeepView.claims(start, in: host, panel: false)
        }

        /// Chats slide on to the dashboard, and the dashboard slides on to the
        /// conversation. The title and the right edge close from either page.
        private func closes(in host: UIView) -> Bool {
            if start.x > host.bounds.width - Self.closingEdge { return true }
            if start.y < host.safeAreaInsets.top + Self.title { return true }
            for scroll in sideways {
                let page = scroll.bounds.width >= host.bounds.width * 0.85
                let room = scroll.contentSize.width - scroll.bounds.width - scroll.contentOffset.x
                if !page || room > 2 { return false }
            }
            return !AndyKeepView.claims(start, in: host, panel: true)
        }

        private var touchedViews: [UIView] {
            var views: [UIView] = []
            var next = touched
            while let view = next {
                views.append(view)
                next = view.superview
            }
            return views
        }

        private var sideways: [UIScrollView] {
            touchedViews.compactMap { $0 as? UIScrollView }.filter { $0.isScrollEnabled && $0.contentSize.width > $0.bounds.width + 2 }
        }

        private var editing: Bool { touchedViews.contains { $0.isFirstResponder && $0 is UITextInput } }
    }
}
