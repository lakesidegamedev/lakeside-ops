import SwiftUI

struct AndyDock: View {
    @EnvironmentObject private var store: AndyStore
    @Binding var selection: AndyTab
    @Namespace private var pill
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    private var maxWidth: CGFloat { verticalSizeClass == .compact ? 700 : 560 }

    private var statusTitle: String {
        if store.needsYouCount > 0 {
            return store.needsYouCount == 1 ? "Needs your decision" : "\(store.needsYouCount) decisions need you"
        }
        if let running = store.runs.first(where: { $0.status == .running }) {
            return running.progress.last(where: { $0.state == .running })?.label ?? "Working on it"
        }
        return "Andy is ready"
    }

    private var statusColor: Color {
        if store.needsYouCount > 0 { return AndyTheme.warning }
        if store.runningCount > 0 { return AndyTheme.accent }
        return AndyTheme.healthy
    }

    private var statusDetail: String {
        if store.pendingApprovals.count > 0 { return "Review" }
        if store.runningCount > 0 { return "Activity" }
        return "Private"
    }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                selection = .activity
            } label: {
                HStack(spacing: 9) {
                    Circle()
                        .fill(statusColor)
                        .frame(width: 8, height: 8)
                        .shadow(color: statusColor.opacity(0.65), radius: 4)
                    Text(statusTitle)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    Spacer(minLength: 8)
                    Text(statusDetail)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 38)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("andy-dock-status")
            .accessibilityLabel("\(statusTitle). Open Activity.")

            Rectangle()
                .fill(AndyTheme.hairline.opacity(0.6))
                .frame(height: 0.75)
                .padding(.horizontal, 12)

            HStack(spacing: 4) {
                ForEach(AndyTab.allCases) { tab in
                    tabButton(tab)
                }
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 5)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .andyGlass(radius: 26)
        .frame(maxWidth: maxWidth)
        .animation(reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 0.82), value: selection)
    }

    private func tabButton(_ tab: AndyTab) -> some View {
        let selected = selection == tab
        return Button {
            selection = tab
        } label: {
            HStack(spacing: 6) {
                Image(systemName: tab.symbol)
                    .font(.callout.weight(.semibold))
                    .accessibilityHidden(true)
                Text(tab.title)
                    .font(.footnote.weight(.semibold))
                    .lineLimit(1)
                if tab == .activity && store.needsYouCount > 0 {
                    Text("\(store.needsYouCount)")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(AndyTheme.onAccent)
                        .padding(.horizontal, 5)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(AndyTheme.selection, in: Capsule())
                        .accessibilityHidden(true)
                }
            }
            .foregroundStyle(selected ? AndyTheme.text : AndyTheme.muted)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 4)
            .background {
                if selected {
                    Capsule()
                        .fill(AndyTheme.selection.opacity(0.22))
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
