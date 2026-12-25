import SwiftUI

/// A smart alert card: what changed, how serious it is, where to look and
/// one action. It mirrors the useful shape of an Andy #dev-bot alert instead
/// of dumping raw monitoring text into the chat.
struct AndyAlertCard: View {
    @EnvironmentObject private var store: AndyStore
    let alert: AndyAlert
    var compact = false
    var onAsk: ((String) -> Void)? = nil

    @State private var dismissing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: alert.severity.symbol)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(alert.severity.color)
                    .frame(width: 34, height: 34)
                    .background(alert.severity.color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(alert.kindTitle.uppercased())
                            .font(.caption2.weight(.bold))
                            .tracking(0.6)
                            .foregroundStyle(alert.severity.color)
                        if let target = alert.targetLabel, !target.isEmpty {
                            Text(target)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(AndyTheme.muted)
                                .lineLimit(1)
                        }
                    }
                    Text(alert.title)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 6)
                Text(AndyFormat.relative(alert.updatedAt))
                    .font(.caption2)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(1)
            }

            if !alert.summary.isEmpty {
                Text(alert.summary)
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(compact ? 3 : nil)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 8) {
                if let actionURL = alert.actionURL, let label = alert.actionLabel, !label.isEmpty {
                    Link(destination: actionURL) {
                        Label(label, systemImage: "arrow.up.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyTheme.accent)
                            .padding(.horizontal, 11)
                            .frame(minHeight: 34)
                            .background(AndyTheme.accent.opacity(0.10), in: Capsule())
                    }
                    .accessibilityIdentifier("andy-alert-open")
                }
                if let prompt = alert.prompt, !prompt.isEmpty {
                    Button {
                        if let onAsk {
                            onAsk(prompt)
                        } else {
                            store.askAndy(prompt: prompt)
                        }
                    } label: {
                        Label("Ask Andy", systemImage: "sparkles")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyTheme.text)
                            .padding(.horizontal, 11)
                            .frame(minHeight: 34)
                            .background(AndyTheme.raised, in: Capsule())
                            .overlay(Capsule().strokeBorder(AndyTheme.border.opacity(0.65), lineWidth: 0.75))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-alert-ask")
                }
                Spacer(minLength: 0)
                Button {
                    guard !dismissing else { return }
                    dismissing = true
                    Task { @MainActor in
                        await store.dismissAlert(id: alert.id)
                        dismissing = false
                    }
                } label: {
                    if dismissing {
                        ProgressView()
                            .controlSize(.small)
                            .frame(width: 34, height: 34)
                    } else {
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(AndyTheme.muted)
                            .frame(width: 34, height: 34)
                            .background(AndyTheme.raised, in: Circle())
                    }
                }
                .buttonStyle(.plain)
                .disabled(dismissing)
                .accessibilityLabel("Dismiss alert")
                .accessibilityIdentifier("andy-alert-dismiss")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 18)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-alert-\(alert.id)")
    }
}

struct AndyAlertsSheet: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if store.activeAlerts.isEmpty {
                        VStack(spacing: 10) {
                            Image(systemName: "checkmark.circle")
                                .font(.title2)
                                .foregroundStyle(AndyTheme.healthy)
                                .accessibilityHidden(true)
                            Text("All clear")
                                .font(.callout.weight(.semibold))
                                .foregroundStyle(AndyTheme.text)
                            Text("Production alerts and release warnings appear here when they need a look.")
                                .font(.caption)
                                .foregroundStyle(AndyTheme.muted)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 44)
                        .accessibilityIdentifier("andy-alerts-empty")
                    } else {
                        ForEach(store.activeAlerts) { alert in
                            AndyAlertCard(alert: alert, onAsk: { prompt in
                                store.askAndy(prompt: prompt)
                                dismiss()
                            })
                        }
                    }
                }
                .padding(16)
            }
            .andyScreen(background: true)
            .toolbarBackground(AndyTheme.background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationTitle("Alerts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task { await store.refreshAlerts() }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(AndyTheme.background)
    }
}
