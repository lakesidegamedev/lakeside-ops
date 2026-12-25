import SwiftUI
import UIKit

/// An inline approval object modelled on Andy's #dev-bot cards: the exact
/// question first, one plain sentence, the pinned scope, then Approve above a
/// quieter Decline. A question opens a fresh conversation and never decides.
struct AndyApprovalCard: View {
    @EnvironmentObject private var store: AndyStore
    let approval: AndyApproval
    var compact = false
    var onAsk: (() -> Void)? = nil

    @State private var choosing: String?
    @State private var failure: String?
    @State private var showDetails = false

    private var smart: AndyApprovalPresentation { approval.smart }
    private var busy: Bool { choosing != nil }
    private var isExpired: Bool {
        guard let expiresAt = approval.expiresAt else { return false }
        return expiresAt <= Date()
    }

    private var orderedChoices: [AndyApprovalChoice] {
        let primary = approval.choices.filter { $0.style == .primary }
        let rest = approval.choices.filter { $0.style != .primary }
        return primary + rest
    }

    var body: some View {
        Group {
            if approval.status == .pending {
                pendingCard
            } else {
                resolvedCard
            }
        }
    }

    private var pendingCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: smart.icon)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(AndyTheme.warning)
                    .frame(width: 34, height: 34)
                    .background(AndyTheme.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(smart.kindLabel.uppercased())
                            .font(.caption2.weight(.bold))
                            .tracking(0.6)
                            .foregroundStyle(AndyTheme.warning)
                        if isExpired {
                            Text("Expired")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyTheme.danger)
                        }
                    }
                    Text(smart.headline)
                        .font(.headline)
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 3) {
                    Text(approval.status.title)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(approval.status.color)
                        .accessibilityIdentifier("andy-approval-status")
                    Text(AndyFormat.relative(approval.createdAt))
                        .font(.caption2)
                        .foregroundStyle(AndyTheme.muted)
                }
            }

            if !approval.summary.isEmpty {
                Text(approval.summary)
                    .font(.callout)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(compact ? 3 : nil)
                    .fixedSize(horizontal: false, vertical: true)
            }

            targetRow

            if let expiresAt = approval.expiresAt {
                Label(
                    isExpired ? "Expired" : "Expires \(expiresAt.formatted(date: .omitted, time: .shortened))",
                    systemImage: "clock"
                )
                .font(.caption)
                .foregroundStyle(isExpired ? AndyTheme.danger : AndyTheme.muted)
            }

            if isExpired {
                Text("This approval has expired. Ask Andy to prepare a fresh one.")
                    .font(.caption)
                    .foregroundStyle(AndyTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                VStack(spacing: 8) {
                    ForEach(orderedChoices) { choice in
                        choiceButton(choice)
                    }
                }
            }

            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(AndyTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("andy-approval-error")
            }

            Text(smart.safetyLine)
                .font(.caption2)
                .foregroundStyle(AndyTheme.muted)
                .fixedSize(horizontal: false, vertical: true)

            DisclosureGroup("Review exact scope", isExpanded: $showDetails) {
                VStack(alignment: .leading, spacing: 8) {
                    if !approval.summary.isEmpty {
                        Text(approval.summary)
                            .font(.caption)
                            .foregroundStyle(AndyTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let target = approval.targetLabel, !target.isEmpty {
                        LabeledContent("Target", value: target)
                    }
                    LabeledContent("Pinned revision", value: String(approval.revision))
                    Text(smart.safetyLine)
                        .font(.caption2)
                        .foregroundStyle(AndyTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.caption)
                .padding(.top, 4)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(AndyTheme.muted)
            .accessibilityIdentifier("andy-approval-details")

            Button {
                if let onAsk {
                    onAsk()
                } else {
                    store.askAndy(prompt: "About the approval \"\(smart.headline)\": ")
                }
            } label: {
                Label("Ask a question first", systemImage: "text.bubble")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.accent)
                    .frame(minHeight: 32)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("andy-approval-ask")
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 22)
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(AndyTheme.warning.opacity(0.32), lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-approval-card")
    }

    private var resolvedCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: approval.status == .approved ? "checkmark.seal.fill" : smart.icon)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(approval.status.color)
                    .frame(width: 34, height: 34)
                    .background(approval.status.color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(smart.kindLabel.uppercased()) · \(approval.status.title.uppercased())")
                        .font(.caption2.weight(.bold))
                        .tracking(0.6)
                        .foregroundStyle(approval.status.color)
                        .accessibilityIdentifier("andy-approval-status")
                    Text(smart.headline)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                    if !approval.summary.isEmpty {
                        Text(approval.summary)
                            .font(.caption)
                            .foregroundStyle(AndyTheme.muted)
                            .lineLimit(compact ? 2 : 4)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                Text(AndyFormat.relative(approval.createdAt))
                    .font(.caption2)
                    .foregroundStyle(AndyTheme.muted)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-approval-card")
    }

    @ViewBuilder private var targetRow: some View {
        if let target = approval.targetLabel, !target.isEmpty {
            if let url = approval.targetURL {
                Link(destination: url) {
                    Label(target, systemImage: "link")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(AndyTheme.accent)
                        .lineLimit(1)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(AndyTheme.accent.opacity(0.09), in: Capsule())
                }
                .accessibilityLabel("Open target \(target)")
            } else {
                Label(target, systemImage: "link")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.text)
                    .lineLimit(1)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(AndyTheme.raised, in: Capsule())
            }
        }
    }

    private func choiceButton(_ choice: AndyApprovalChoice) -> some View {
        let sending = choosing == choice.id
        return Button {
            respond(choice)
        } label: {
            HStack(spacing: 8) {
                if sending {
                    ProgressView()
                        .controlSize(.small)
                        .tint(foreground(for: choice.style))
                        .accessibilityHidden(true)
                } else if choice.style == .primary {
                    Image(systemName: "checkmark")
                        .font(.callout.weight(.bold))
                        .accessibilityHidden(true)
                } else if choice.style == .destructive {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .accessibilityHidden(true)
                }
                Text(sending ? inFlightLabel(for: choice) : label(for: choice))
                    .font(.callout.weight(.semibold))
                    .lineLimit(2)
                Spacer(minLength: 0)
            }
            .foregroundStyle(foreground(for: choice.style))
            .padding(.horizontal, 15)
            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
            .background(background(for: choice.style), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 15, style: .continuous)
                    .strokeBorder(border(for: choice.style), lineWidth: 0.8)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityIdentifier("andy-approval-\(choice.id)")
        .accessibilityHint("Applies only to the exact step shown.")
    }

    private func label(for choice: AndyApprovalChoice) -> String {
        let lowered = choice.label.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if choice.style == .primary && (lowered.isEmpty || lowered == "approve" || lowered == "allow") {
            return smart.primaryActionLabel
        }
        if choice.style == .destructive && (lowered.isEmpty || lowered == "reject" || lowered == "deny") {
            return "Decline"
        }
        return choice.label.isEmpty ? (choice.style == .primary ? smart.primaryActionLabel : "Continue") : choice.label
    }

    private func inFlightLabel(for choice: AndyApprovalChoice) -> String {
        switch choice.style {
        case .primary: return "Saving approval..."
        case .destructive: return "Declining..."
        case .neutral: return "Sending..."
        }
    }

    private func respond(_ choice: AndyApprovalChoice) {
        guard !busy, !isExpired else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        choosing = choice.id
        failure = nil
        Task { @MainActor in
            let ok = await store.respond(approvalID: approval.id, choiceID: choice.id)
            choosing = nil
            if !ok {
                failure = store.lastError ?? "Could not save that decision. Try again."
            }
        }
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
        case .destructive: return AndyTheme.raised
        case .neutral: return AndyTheme.raised
        }
    }

    private func border(for style: AndyApprovalStyle) -> Color {
        switch style {
        case .primary: return Color.clear
        case .destructive: return AndyTheme.danger.opacity(0.22)
        case .neutral: return AndyTheme.border.opacity(0.6)
        }
    }
}
