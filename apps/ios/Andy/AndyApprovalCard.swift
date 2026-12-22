import SwiftUI

struct AndyApprovalCard: View {
    @EnvironmentObject private var store: AndyStore
    let approval: AndyApproval
    var compact = false
    @State private var choosing: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "checkmark.seal")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.warning)
                    .accessibilityHidden(true)
                Text("Approval")
                    .font(.caption.weight(.semibold))
                    .textCase(.uppercase)
                    .tracking(0.6)
                    .foregroundStyle(AndyTheme.muted)
                Spacer(minLength: 8)
                Text(approval.status.title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(approval.status.color)
                    .accessibilityIdentifier("andy-approval-status")
            }

            Text(approval.title)
                .font(.headline)
                .foregroundStyle(AndyTheme.text)
                .fixedSize(horizontal: false, vertical: true)

            Text(approval.summary)
                .font(.callout)
                .foregroundStyle(AndyTheme.muted)
                .lineLimit(compact ? 3 : nil)
                .fixedSize(horizontal: false, vertical: true)

            if let target = approval.targetLabel, !target.isEmpty {
                Label(target, systemImage: "link")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(AndyTheme.text)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(AndyTheme.raised.opacity(0.8), in: Capsule())
                    .accessibilityLabel("Applies to \(target)")
            }

            if approval.status == .pending {
                VStack(spacing: 8) {
                    ForEach(approval.choices) { choice in
                        choiceButton(choice)
                    }
                }
                .padding(.top, 2)

                Text("This resolves only the exact step Andy already offered.")
                    .font(.caption2)
                    .foregroundStyle(AndyTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(AndyTheme.card.opacity(0.94), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(
                    approval.status == .pending ? AndyTheme.warning.opacity(0.38) : AndyTheme.border.opacity(0.4),
                    lineWidth: 0.9
                )
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-approval-card")
    }

    private func choiceButton(_ choice: AndyApprovalChoice) -> some View {
        Button {
            guard choosing == nil else { return }
            choosing = choice.id
            Task { @MainActor in
                await store.respond(approvalID: approval.id, choiceID: choice.id)
                choosing = nil
            }
        } label: {
            HStack(spacing: 8) {
                if choosing == choice.id {
                    ProgressView()
                        .tint(foreground(for: choice.style))
                        .accessibilityHidden(true)
                } else if choice.requiresUnlock {
                    Image(systemName: "faceid")
                        .font(.callout.weight(.semibold))
                        .accessibilityHidden(true)
                }
                Text(choice.label)
                    .font(.callout.weight(.semibold))
                    .lineLimit(2)
                Spacer(minLength: 0)
            }
            .foregroundStyle(foreground(for: choice.style))
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(background(for: choice.style), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .strokeBorder(border(for: choice.style), lineWidth: 0.8)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(choosing != nil)
        .accessibilityIdentifier("andy-approval-\(choice.id)")
        .accessibilityHint(choice.requiresUnlock ? "Requires device unlock. Applies only to the exact step shown." : "Applies only to the exact step shown.")
    }

    private func foreground(for style: AndyApprovalStyle) -> Color {
        switch style {
        case .primary: return AndyTheme.onAccent
        case .destructive: return AndyTheme.danger
        case .neutral: return AndyTheme.text
        }
    }

    private func background(for style: AndyApprovalStyle) -> Color {
        switch style {
        case .primary: return AndyTheme.accent
        case .destructive: return AndyTheme.danger.opacity(0.10)
        case .neutral: return AndyTheme.raised.opacity(0.85)
        }
    }

    private func border(for style: AndyApprovalStyle) -> Color {
        switch style {
        case .primary: return Color.clear
        case .destructive: return AndyTheme.danger.opacity(0.28)
        case .neutral: return AndyTheme.border.opacity(0.5)
        }
    }
}
