import SwiftUI

/// One alert: what changed, where to look, and one thing to do about it.
struct AndyAlertCard: View {
    @EnvironmentObject private var store: AndyStore
    let alert: AndyAlert

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Circle().fill(alert.severity.color).frame(width: 7, height: 7)
                Text(alert.kindTitle).font(.footnote.weight(.medium))
                if let target = alert.targetLabel, !target.isEmpty { Text(target).font(.footnote).lineLimit(1) }
                Spacer(minLength: 6)
                Text(AndyFormat.relative(alert.updatedAt)).font(.caption)
            }
            .foregroundStyle(AndyTheme.muted)
            VStack(alignment: .leading, spacing: 5) {
                Text(alert.title).font(.callout.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                if !alert.summary.isEmpty {
                    Text(alert.summary).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: 8) {
                if let prompt = alert.prompt, !prompt.isEmpty {
                    Button("Ask Andy") { store.askAndy(prompt: prompt) }
                        .buttonStyle(AndyPill())
                        .accessibilityIdentifier("andy-alert-ask")
                }
                if let url = alert.actionURL, let label = alert.actionLabel, !label.isEmpty {
                    Link(label, destination: url)
                        .buttonStyle(AndyPill(solid: false))
                        .accessibilityIdentifier("andy-alert-open")
                }
                Spacer(minLength: 0)
                Button("Dismiss") {
                    AndyHaptics.light()
                    Task { await store.dismissAlert(id: alert.id) }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(AndyTheme.muted)
                .buttonStyle(AndyPress())
                .frame(minHeight: 36)
                .accessibilityIdentifier("andy-alert-dismiss")
            }
        }
        .padding(17)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 26)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-alert-\(alert.id)")
    }
}

/// A sheet's title row with one way out.
struct AndySheetHeader: View {
    let title: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        HStack {
            Text(title).font(.system(size: 28, weight: .regular)).tracking(-0.8)
            Spacer()
            Button("Done") { dismiss() }.buttonStyle(AndyPill(solid: false)).accessibilityIdentifier("andy-sheet-done")
        }
        .padding(.top, 8)
    }
}

struct AndyAlertsSheet: View {
    @EnvironmentObject private var store: AndyStore
    @State private var clearing = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 11) {
                AndySheetHeader(title: "Alerts")
                if store.activeAlerts.isEmpty {
                    Text("All clear.").font(.subheadline).foregroundStyle(AndyTheme.muted).accessibilityIdentifier("andy-alerts-empty")
                }
                if store.alertCount > 1 {
                    HStack {
                        Text("\(store.alertCount) open").font(.subheadline).foregroundStyle(AndyTheme.muted)
                        Spacer()
                        Button("Clear all") { clearing = true }
                            .buttonStyle(AndyPill(solid: false))
                            .accessibilityIdentifier("andy-alerts-clear")
                            .confirmationDialog("Clear all \(store.alertCount) alerts?", isPresented: $clearing, titleVisibility: .visible) {
                                Button("Clear alerts", role: .destructive) {
                                    AndyHaptics.medium()
                                    Task { await store.clearAlerts() }
                                }
                            }
                    }
                }
                ForEach(store.activeAlerts) { alert in
                    AndyAlertCard(alert: alert).transition(.opacity.combined(with: .scale(scale: 0.96)))
                }
            }
            .padding(16)
            .animation(AndyMotion.settle, value: store.activeAlerts.map(\.id))
        }
        .task { await store.refreshAlerts() }
        .presentationDetents([.medium, .large])
    }
}
