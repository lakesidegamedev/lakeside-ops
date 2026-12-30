import SwiftUI
import UIKit

/// Andy's visual system. Dark is the default: near-black with cool, quiet
/// light behind real glass. Light uses a soft paper tone. Colour is kept for
/// state: amber waits on the owner, green is live, cool grey is moving.
enum AndyTheme {
    static func adaptive(_ dark: UInt32, _ light: UInt32, darkAlpha: CGFloat = 1, lightAlpha: CGFloat = 1) -> Color {
        Color(uiColor: UIColor { traits in
            let isDark = traits.userInterfaceStyle == .dark
            let hex = isDark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 255) / 255,
                green: CGFloat((hex >> 8) & 255) / 255,
                blue: CGFloat(hex & 255) / 255,
                alpha: isDark ? darkAlpha : lightAlpha
            )
        })
    }

    static let background = adaptive(0x07080C, 0xF7F8FA)
    /// A solid surface for sheets and places glass cannot be used.
    static let solid = adaptive(0x14161D, 0xFFFFFF)
    static let surface = adaptive(0xFFFFFF, 0xFFFFFF, darkAlpha: 0.075, lightAlpha: 0.86)
    static let raised = adaptive(0xFFFFFF, 0x181E2E, darkAlpha: 0.10, lightAlpha: 0.06)
    static let border = adaptive(0xFFFFFF, 0x181E2E, darkAlpha: 0.16, lightAlpha: 0.10)
    static let hairline = adaptive(0xFFFFFF, 0x181E2E, darkAlpha: 0.10, lightAlpha: 0.09)
    static let text = adaptive(0xF3F5FB, 0x12172A)
    static let muted = adaptive(0xE2E6F0, 0x18203E, darkAlpha: 0.62, lightAlpha: 0.64)
    static let accent = adaptive(0xC3D0E0, 0x3D4E6C)
    static let primary = adaptive(0xE9ECF1, 0x12172A)
    static let onPrimary = adaptive(0x0A0E1C, 0xFFFFFF)
    static let toggle = adaptive(0x8FA3BD, 0x5B7192)
    static let healthy = adaptive(0x93C9B2, 0x2F7A5C)
    static let warning = adaptive(0xD9AB86, 0x8F6240)
    static let danger = adaptive(0xE39C98, 0xA8433D)
    static let ownerBubble = adaptive(0xFFFFFF, 0x181E2E, darkAlpha: 0.115, lightAlpha: 0.075)
    static let shadow = adaptive(0x00000C, 0x2E448C, darkAlpha: 0.30, lightAlpha: 0.12)

    /// Chart series in fixed order. Checked for colour blindness and contrast
    /// on both surfaces; never add a fourth by hand.
    static let series: [Color] = [
        adaptive(0x5B93D6, 0x3B72B8),
        adaptive(0xCC8A50, 0xB0692A),
        adaptive(0x9A7FD6, 0x7A5CC0)
    ]
}

enum AndyHaptics {
    static func light() {
        guard !AndyMotion.frozen else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    static func medium() {
        guard !AndyMotion.frozen else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }

    static func success() {
        guard !AndyMotion.frozen else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }
}

enum AndyMotion {
    static let frozen = ProcessInfo.processInfo.arguments.contains("--uitest-fixtures")
        || ProcessInfo.processInfo.arguments.contains("--fixtures")
    static let frozenPhase: Double = 0.6

    static func phase(_ date: Date, period: Double) -> Double {
        if frozen { return frozenPhase }
        return (date.timeIntervalSinceReferenceDate / period).truncatingRemainder(dividingBy: 1)
    }
}

/// A quiet turning ring. Core Animation runs it, so it costs nothing on the
/// main thread however many are visible.
struct AndySpinner: View {
    var tint: Color = AndyTheme.accent
    var size: CGFloat = 16
    @State private var turning = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Circle()
            .strokeBorder(
                AngularGradient(colors: [tint.opacity(0.04), tint], center: .center),
                lineWidth: max(1.6, size * 0.14)
            )
            .frame(width: size, height: size)
            .rotationEffect(.degrees(turning ? 360 : 0))
            .onAppear {
                guard !reduceMotion, !AndyMotion.frozen else { return }
                withAnimation(.linear(duration: 1.3).repeatForever(autoreverses: false)) { turning = true }
            }
            .accessibilityHidden(true)
    }
}

/// The ring beside a row: turning while Andy works, still amber when he waits.
struct AndyStateRing: View {
    let status: AndyRunStatus?
    var size: CGFloat = 18

    var body: some View {
        switch status {
        case .queued, .running, .stopping:
            AndySpinner(size: size)
        case .waiting:
            Circle().strokeBorder(AndyTheme.warning, lineWidth: 2.4).frame(width: size, height: size)
        case .failed:
            Image(systemName: "exclamationmark").font(.system(size: size * 0.7, weight: .semibold))
                .foregroundStyle(AndyTheme.danger).frame(width: size, height: size)
        default:
            Image(systemName: "checkmark").font(.system(size: size * 0.62, weight: .semibold))
                .foregroundStyle(AndyTheme.muted).frame(width: size, height: size)
        }
    }
}

struct AndyShimmerText: View {
    let text: String
    var full: Color = AndyTheme.text
    var dim: Color = AndyTheme.muted
    var active = true
    @State private var width: CGFloat = 0
    @State private var onScreen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    static let period: CGFloat = 220
    static let duration: Double = 2.2

    var body: some View {
        if !active || reduceMotion {
            Text(text).foregroundStyle(dim)
        } else {
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: AndyMotion.frozen || !onScreen || scenePhase != .active)) { context in
                Text(text).foregroundStyle(style(AndyMotion.phase(context.date, period: Self.duration)))
            }
            .background {
                GeometryReader { geometry in
                    Color.clear
                        .onAppear { width = geometry.size.width }
                        .onChange(of: geometry.size.width) { _, next in width = next }
                }
            }
            .onAppear { onScreen = true }
            .onDisappear { onScreen = false }
        }
    }

    private func style(_ phase: Double) -> AnyShapeStyle {
        guard width >= 1 else { return AnyShapeStyle(dim) }
        return AnyShapeStyle(gradient(phase: phase, width: width))
    }

    private func gradient(phase: Double, width: CGFloat) -> LinearGradient {
        let start = CGFloat(phase) * Self.period - Self.period
        let tiles = max(1, Int(((width - start) / Self.period).rounded(.up)))
        let span = CGFloat(tiles) * Self.period
        var stops: [Gradient.Stop] = []
        for index in 0..<tiles {
            let base = CGFloat(index) / CGFloat(tiles)
            stops.append(Gradient.Stop(color: dim, location: base))
            stops.append(Gradient.Stop(color: full, location: base + 0.5 / CGFloat(tiles)))
        }
        stops.append(Gradient.Stop(color: dim, location: 1))
        return LinearGradient(
            stops: stops,
            startPoint: UnitPoint(x: start / width, y: 0.5),
            endPoint: UnitPoint(x: (start + span) / width, y: 0.5)
        )
    }
}

/// Floating glass: the system material on iOS 26, a matching blur before it.
/// Only for things that float above content; cards inside a scroll view use
/// `andyCard`, which does not blur and stays cheap.
private struct AndyGlassModifier: ViewModifier {
    let radius: CGFloat
    let interactive: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if reduceTransparency {
            content
                .background(AndyTheme.solid, in: shape)
                .overlay(shape.strokeBorder(AndyTheme.border, lineWidth: 0.75))
        } else if #available(iOS 26.0, *) {
            content.glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
        } else {
            content
                .background(AndyTheme.surface, in: shape)
                .background(.ultraThinMaterial, in: shape)
                .overlay(shape.strokeBorder(AndyEdge.light, lineWidth: 0.8))
                .shadow(color: AndyTheme.shadow, radius: 18, x: 0, y: 8)
        }
    }
}

enum AndyEdge {
    static let light = LinearGradient(
        colors: [
            AndyTheme.adaptive(0xFFFFFF, 0xFFFFFF, darkAlpha: 0.30, lightAlpha: 0.95),
            AndyTheme.adaptive(0xFFFFFF, 0x181E2E, darkAlpha: 0.07, lightAlpha: 0.07)
        ],
        startPoint: .top,
        endPoint: .bottom
    )
}

private struct AndyCardModifier: ViewModifier {
    let radius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(AndyTheme.surface, in: shape)
            .overlay(shape.strokeBorder(AndyEdge.light, lineWidth: 0.7))
    }
}

extension View {
    func andyGlass(radius: CGFloat = 26, interactive: Bool = false) -> some View {
        modifier(AndyGlassModifier(radius: radius, interactive: interactive))
    }

    func andyCard(radius: CGFloat = 24) -> some View {
        modifier(AndyCardModifier(radius: radius))
    }

    func andyScreen(background: Bool = true) -> some View {
        self
            .background {
                if background { AndyVeil() }
            }
            .foregroundStyle(AndyTheme.text)
    }
}

/// A round glass button, 46 points, used for everything floating in a corner.
struct AndyRoundButton: View {
    let symbol: String
    let label: String
    var identifier: String = ""
    var bright = false
    var action: () -> Void

    var body: some View {
        Button {
            AndyHaptics.light()
            action()
        } label: {
            let icon = Image(systemName: symbol)
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(bright ? AndyTheme.onPrimary : AndyTheme.text)
                .frame(width: 46, height: 46)
                .contentShape(Circle())
            if bright {
                icon.background(AndyTheme.primary, in: Circle())
            } else {
                icon.andyGlass(radius: 23, interactive: true)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }
}

/// The app's two button weights: solid for the main action, quiet for the rest.
struct AndyPill: ButtonStyle {
    var solid = true
    var wide = false
    var tint: Color? = nil

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .foregroundStyle(tint ?? (solid ? AndyTheme.onPrimary : AndyTheme.text))
            .padding(.horizontal, 16)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? 46 : 36)
            .background(solid ? AndyTheme.primary : AndyTheme.raised, in: Capsule())
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Minutes and seconds since a moment, ticking once a second.
struct AndyElapsed: View {
    let since: Date

    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { context in
            Text(AndyFormat.minutes(context.date.timeIntervalSince(since)))
                .monospacedDigit()
        }
        .accessibilityHidden(true)
    }
}
