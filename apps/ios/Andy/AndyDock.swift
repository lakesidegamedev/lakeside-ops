import SwiftUI

struct AndyDock: View {
    @EnvironmentObject private var store: AndyStore
    @Binding var selection: AndyTab
    @Namespace private var pill
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    private var maxWidth: CGFloat { verticalSizeClass == .compact ? 460 : 380 }

    var body: some View {
        HStack(spacing: 4) {
            ForEach(AndyTab.allCases) { tab in
                tabButton(tab)
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 5)
        .andyGlass(radius: 28)
        .frame(maxWidth: maxWidth)
        .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.82), value: selection)
    }

    private func tabButton(_ tab: AndyTab) -> some View {
        let selected = selection == tab
        return Button {
            if selection != tab { AndyHaptics.light() }
            selection = tab
        } label: {
            HStack(spacing: 4) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: tab.symbol)
                        .font(.subheadline.weight(.semibold))
                        .accessibilityHidden(true)
                    if tab == .activity && store.needsYouCount > 0 {
                        Text("\(store.needsYouCount)")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4)
                            .frame(minWidth: 14, minHeight: 14)
                            .background(AndyTheme.warning, in: Capsule())
                            .offset(x: 8, y: -6)
                            .accessibilityHidden(true)
                    }
                }
                Text(tab.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
            .foregroundStyle(selected ? AndyTheme.accent : AndyTheme.muted)
            .frame(maxWidth: .infinity, minHeight: 42)
            .padding(.horizontal, 4)
            .background {
                if selected {
                    Capsule()
                        .fill(AndyTheme.accent.opacity(0.12))
                        .matchedGeometryEffect(id: "andy-dock-pill", in: pill)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(accessibilityLabel(for: tab))
        .accessibilityIdentifier("andy-dock-\(tab.rawValue)")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func accessibilityLabel(for tab: AndyTab) -> String {
        if tab == .activity && store.needsYouCount > 0 {
            return "Activity, \(store.needsYouCount) waiting on you"
        }
        return tab.title
    }
}
