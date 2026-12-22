import SwiftUI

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

    static let backgroundTop = adaptive(0x0D0F1C, 0xF7F8FD)
    static let backgroundBottom = adaptive(0x131628, 0xEDF0F9)
    static let card = adaptive(0x1B1E31, 0xFFFFFF)
    static let raised = adaptive(0x252A44, 0xEEF1F9)
    static let border = adaptive(0x343A5C, 0xD8DDEB)
    static let hairline = adaptive(0x2C3150, 0xE1E5F0)
    static let text = adaptive(0xF1F3FA, 0x171A2B)
    static let muted = adaptive(0x9CA2BA, 0x646B84)
    static let accent = adaptive(0x8F99FF, 0x4F46E5)
    static let selection = adaptive(0xA5B4FC, 0x4338CA)
    static let onAccent = adaptive(0x0B0D18, 0xFFFFFF)
    static let healthy = adaptive(0x34D399, 0x16A34A)
    static let warning = adaptive(0xFBBF24, 0xB45309)
    static let danger = adaptive(0xF87171, 0xDC2626)
}

struct AndyAmbientBackground: View {
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                LinearGradient(
                    colors: [AndyTheme.backgroundTop, AndyTheme.backgroundBottom],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                RadialGradient(
                    colors: [Color(red: 0.36, green: 0.39, blue: 0.98).opacity(0.34), .clear],
                    center: .topLeading,
                    startRadius: 12,
                    endRadius: max(geometry.size.width * 0.95, 320)
                )
                RadialGradient(
                    colors: [Color(red: 0.08, green: 0.72, blue: 0.74).opacity(0.18), .clear],
                    center: .bottomTrailing,
                    startRadius: 12,
                    endRadius: max(geometry.size.width * 0.9, 300)
                )
                RadialGradient(
                    colors: [Color(red: 0.52, green: 0.29, blue: 0.97).opacity(0.18), .clear],
                    center: UnitPoint(x: 0.15, y: 0.78),
                    startRadius: 12,
                    endRadius: max(geometry.size.width * 0.8, 280)
                )
            }
            .ignoresSafeArea()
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
                            Color(red: 0.32, green: 0.35, blue: 0.96),
                            Color(red: 0.22, green: 0.74, blue: 0.88)
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
            Circle()
                .strokeBorder(Color.white.opacity(0.38), lineWidth: max(1, size * 0.035))
            Text("A")
                .font(.system(size: size * 0.46, weight: .bold, design: .rounded))
                .foregroundStyle(.white)
                .offset(y: -size * 0.01)
        }
        .frame(width: size, height: size)
        .shadow(color: AndyTheme.accent.opacity(0.35), radius: size * 0.16, x: 0, y: size * 0.06)
        .accessibilityHidden(true)
    }
}

private struct AndyGlassModifier: ViewModifier {
    let radius: CGFloat
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if #available(iOS 26.0, *) {
            if reduceTransparency {
                content
                    .background(AndyTheme.card, in: shape)
                    .clipShape(shape)
                    .overlay(shape.strokeBorder(AndyTheme.border.opacity(0.65), lineWidth: 0.75))
            } else {
                // One Liquid Glass layer. Stacking glass or shadows on top
                // turns the surface milky and doubles the edges.
                content
                    .clipShape(shape)
                    .glassEffect(.regular, in: shape)
            }
        } else {
            content
                .background {
                    shape.fill(AndyTheme.card.opacity(reduceTransparency ? 0.98 : 0.58))
                        .background(.ultraThinMaterial, in: shape)
                }
                .clipShape(shape)
                .overlay(shape.strokeBorder(AndyTheme.border.opacity(0.55), lineWidth: 0.75))
                .shadow(color: Color.black.opacity(0.18), radius: 16, x: 0, y: 6)
        }
    }
}

private struct AndyCardModifier: ViewModifier {
    let radius: CGFloat
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(AndyTheme.card.opacity(0.88), in: shape)
            .overlay(shape.strokeBorder(AndyTheme.border.opacity(0.42), lineWidth: 0.75))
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
            Image(systemName: status.symbol)
                .font(.caption2.weight(.semibold))
            Text(status.title)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(status.color)
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(status.color.opacity(0.13), in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Status: \(status.title)")
    }
}
