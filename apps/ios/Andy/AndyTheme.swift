import SwiftUI
import UIKit

/// Andy's visual system. Light is the default: an off-white canvas, white
/// cards, soft blue owner bubbles and calm grey assistant bubbles. Dark uses
/// true black for OLED with small grey steps for raised surfaces.
enum AndyTheme {
    static func adaptive(_ dark: UInt32, _ light: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 255) / 255,
                green: CGFloat((hex >> 8) & 255) / 255,
                blue: CGFloat(hex & 255) / 255,
                alpha: 1
            )
        })
    }

    static func lightOnly(_ hex: UInt32, alpha: CGFloat) -> Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? .clear
                : UIColor(
                    red: CGFloat((hex >> 16) & 255) / 255,
                    green: CGFloat((hex >> 8) & 255) / 255,
                    blue: CGFloat(hex & 255) / 255,
                    alpha: alpha
                )
        })
    }

    static let background = adaptive(0x000000, 0xF8F9FC)
    static let surface = adaptive(0x111113, 0xFFFFFF)
    static let raised = adaptive(0x1C1C1E, 0xEEF1F7)
    static let border = adaptive(0x2A2A2D, 0xE3E7EE)
    static let hairline = adaptive(0x242428, 0xE7EAF0)
    static let text = adaptive(0xF5F7FA, 0x12151C)
    static let muted = adaptive(0x9095A0, 0x626E7E)
    static let accent = adaptive(0x38BDF8, 0x0284C7)
    static let accentSoft = adaptive(0x102534, 0xE0F2FE)
    static let selection = adaptive(0x38BDF8, 0x0284C7)
    static let onAccent = adaptive(0x06222F, 0xFFFFFF)
    static let healthy = adaptive(0x21C8A0, 0x0D9488)
    static let warning = adaptive(0xE3BA88, 0xB26A12)
    static let danger = adaptive(0xF08A8A, 0xC0392B)
    static let assistantBubble = adaptive(0x18181B, 0xF1F4F9)
    static let ownerBubble = adaptive(0x143350, 0xDCEBFF)
    static let ownerInk = adaptive(0xEEF8FF, 0x0D243C)
    static let shadow = lightOnly(0x1B2A3C, alpha: 0.06)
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

struct AndyAmbientBackground: View {
    var body: some View {
        ZStack {
            AndyTheme.background
            RadialGradient(
                colors: [AndyTheme.accent.opacity(0.10), .clear],
                center: .top,
                startRadius: 10,
                endRadius: 380
            )
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

struct AndyMark: View {
    var size: CGFloat = 36

    var body: some View {
        ZStack {
            Circle()
                .fill(
                    LinearGradient(
                        colors: [
                            Color(red: 0.19, green: 0.55, blue: 0.96),
                            Color(red: 0.14, green: 0.78, blue: 0.72)
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
            Circle()
                .strokeBorder(Color.white.opacity(0.30), lineWidth: max(0.8, size * 0.03))
            Text("A")
                .font(.system(size: size * 0.45, weight: .bold, design: .rounded))
                .foregroundStyle(.white)
                .offset(y: -size * 0.01)
        }
        .frame(width: size, height: size)
        .shadow(color: AndyTheme.accent.opacity(0.22), radius: size * 0.14, x: 0, y: size * 0.05)
        .accessibilityHidden(true)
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

struct AndySpinner: View {
    var tint: Color = AndyTheme.accent
    var size: CGFloat = 16
    @State private var onScreen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    static let duration: Double = 1.2

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || AndyMotion.frozen || !onScreen || scenePhase != .active)) { context in
            let phase = AndyMotion.phase(context.date, period: Self.duration)
            Canvas { canvas, area in
                let side = min(area.width, area.height)
                let center = CGPoint(x: area.width / 2, y: area.height / 2)
                let length = side * 0.25
                let thickness = max(1.4, side * 0.09)
                let radius = side * 0.34
                for index in 0..<12 {
                    let opacity: Double
                    if reduceMotion {
                        opacity = 0.55
                    } else {
                        var progress = phase - Double(index) / 12
                        progress -= progress.rounded(.down)
                        opacity = 1 - 0.85 * progress
                    }
                    let angle = Double(index) * .pi / 6
                    var bar = canvas
                    bar.translateBy(x: center.x, y: center.y)
                    bar.rotate(by: .radians(angle))
                    let rect = CGRect(x: radius - length / 2, y: -thickness / 2, width: length, height: thickness)
                    bar.fill(Path(roundedRect: rect, cornerRadius: thickness / 2), with: .color(tint.opacity(opacity)))
                }
            }
        }
        .frame(width: size, height: size)
        .onAppear { onScreen = true }
        .onDisappear { onScreen = false }
        .accessibilityHidden(true)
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

private struct AndyGlassModifier: ViewModifier {
    let radius: CGFloat
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background {
                if reduceTransparency {
                    shape.fill(AndyTheme.surface)
                } else {
                    shape.fill(AndyTheme.surface.opacity(0.94))
                        .background(.ultraThinMaterial, in: shape)
                }
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(AndyTheme.border.opacity(0.75), lineWidth: 0.75))
            .shadow(color: AndyTheme.shadow, radius: 14, x: 0, y: 4)
    }
}

private struct AndyCardModifier: ViewModifier {
    let radius: CGFloat
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(AndyTheme.surface, in: shape)
            .overlay(shape.strokeBorder(AndyTheme.border.opacity(0.7), lineWidth: 0.75))
            .shadow(color: AndyTheme.shadow, radius: 8, x: 0, y: 2)
    }
}

extension View {
    func andyGlass(radius: CGFloat = 26) -> some View {
        modifier(AndyGlassModifier(radius: radius))
    }

    func andyCard(radius: CGFloat = 20) -> some View {
        modifier(AndyCardModifier(radius: radius))
    }

    func andyScreen(background: Bool = true) -> some View {
        self
            .background {
                if background {
                    AndyAmbientBackground()
                }
            }
            .foregroundStyle(AndyTheme.text)
            .toolbarBackground(.hidden, for: .navigationBar)
    }
}

struct AndyCard<Content: View>: View {
    var padding: CGFloat = 16
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            content()
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard()
    }
}

struct AndyStatusPill: View {
    let status: AndyRunStatus

    var body: some View {
        HStack(spacing: 5) {
            if status == .running || status == .queued {
                AndySpinner(tint: status.color, size: 11)
            } else {
                Image(systemName: status.symbol)
                    .font(.caption2.weight(.semibold))
            }
            Text(status.title)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(status.color)
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(status.color.opacity(0.12), in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Status: \(status.title)")
    }
}

/// Graceful, compact vertical tool-call trace shared between inline Chat
/// loading, completed Chat replies, and Activity run cards.
struct AndyToolTraceView: View {
    let steps: [AndyProgressStep]
    var maxCollapsed: Int = 4
    var showGuide: Bool = true
    @State private var expanded = false

    private var visibleSteps: [AndyProgressStep] {
        if expanded || steps.count <= maxCollapsed {
            return steps
        }
        return Array(steps.suffix(maxCollapsed))
    }

    private var hiddenCount: Int {
        max(0, steps.count - visibleSteps.count)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if hiddenCount > 0 {
                Button {
                    withAnimation(.easeOut(duration: 0.18)) { expanded = true }
                } label: {
                    Text("Show \(hiddenCount) earlier \(hiddenCount == 1 ? "step" : "steps")")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                }
                .buttonStyle(.plain)
            } else if expanded && steps.count > maxCollapsed {
                Button {
                    withAnimation(.easeOut(duration: 0.18)) { expanded = false }
                } label: {
                    Text("Hide earlier steps")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                }
                .buttonStyle(.plain)
            }

            ForEach(visibleSteps) { step in
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    stepIcon(for: step.state)
                        .frame(width: 13, alignment: .center)
                        .accessibilityHidden(true)
                    Text(step.label)
                        .font(.caption)
                        .foregroundStyle(step.state == .running ? AndyTheme.text : AndyTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(step.label), \(stepLabel(step.state))")
            }
        }
        .padding(.leading, showGuide ? 12 : 0)
        .overlay(alignment: .leading) {
            if showGuide {
                Capsule()
                    .fill(AndyTheme.border.opacity(0.75))
                    .frame(width: 1.5)
                    .padding(.vertical, 2)
            }
        }
    }

    @ViewBuilder
    private func stepIcon(for state: AndyStepState) -> some View {
        switch state {
        case .running:
            Circle()
                .fill(AndyTheme.accent)
                .frame(width: 5.5, height: 5.5)
        case .done:
            Image(systemName: "checkmark")
                .font(.system(size: 9.5, weight: .bold))
                .foregroundStyle(AndyTheme.healthy.opacity(0.85))
        case .failed:
            Image(systemName: "exclamationmark")
                .font(.system(size: 9.5, weight: .bold))
                .foregroundStyle(AndyTheme.danger)
        case .stopped:
            Image(systemName: "minus")
                .font(.system(size: 9.5, weight: .bold))
                .foregroundStyle(AndyTheme.muted)
        case .pending:
            Circle()
                .strokeBorder(AndyTheme.muted.opacity(0.6), lineWidth: 1.2)
                .frame(width: 5.5, height: 5.5)
        }
    }

    private func stepLabel(_ state: AndyStepState) -> String {
        switch state {
        case .pending: return "pending"
        case .running: return "in progress"
        case .done: return "done"
        case .failed: return "failed"
        case .stopped: return "stopped"
        }
    }
}
