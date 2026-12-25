import SwiftUI

struct AndyActivityView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var filter: AndyActivityFilter = .all
    @State private var showAlerts = false

    private var visibleRuns: [AndyRun] {
        store.filteredRuns(filter)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    header
                    summary
                    alertsSection
                    workSection
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 18)
            }
            .andyScreen(background: false)
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $showAlerts) {
                AndyAlertsSheet()
                    .environmentObject(store)
            }
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Activity")
                    .font(.system(.largeTitle, design: .rounded).weight(.bold))
                    .foregroundStyle(AndyTheme.text)
                Text("Alerts, decisions and recent work")
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
            }
            Spacer(minLength: 8)
            if store.alertCount > 0 {
                Button {
                    showAlerts = true
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "bell.badge.fill")
                        Text("\(store.alertCount)")
                            .monospacedDigit()
                    }
                    .font(.caption.weight(.bold))
                    .foregroundStyle(AndyTheme.warning)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 34)
                    .background(AndyTheme.warning.opacity(0.12), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(store.alertCount) active alerts")
                .accessibilityIdentifier("andy-activity-alerts")
            }
        }
    }

    private var summary: some View {
        HStack(spacing: 10) {
            summaryTile(
                value: store.needsYouCount,
                label: "Needs you",
                color: store.needsYouCount > 0 ? AndyTheme.warning : AndyTheme.muted,
                symbol: "hand.raised.fill",
                identifier: "andy-summary-needs-you"
            ) {
                filter = .needsYou
            }
            summaryTile(
                value: store.runningCount,
                label: "Running",
                color: store.runningCount > 0 ? AndyTheme.healthy : AndyTheme.muted,
                symbol: "progress.indicator",
                identifier: "andy-summary-running"
            ) {
                filter = .running
            }
            summaryTile(
                value: store.alertCount,
                label: "Alerts",
                color: store.alertCount > 0 ? AndyTheme.danger : AndyTheme.muted,
                symbol: "bell.badge.fill",
                identifier: "andy-summary-alerts"
            ) {
                showAlerts = true
            }
        }
    }

    private func summaryTile(
        value: Int,
        label: String,
        color: Color,
        symbol: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: symbol)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(color)
                        .frame(width: 26, height: 26)
                        .background(color.opacity(0.12), in: Circle())
                        .accessibilityHidden(true)
                    Spacer(minLength: 0)
                    Text("\(value)")
                        .font(.system(.title2, design: .rounded).weight(.bold))
                        .monospacedDigit()
                        .foregroundStyle(AndyTheme.text)
                        .accessibilityIdentifier(identifier)
                }
                Text(label)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .andyCard(radius: 18)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label): \(value)")
    }

    @ViewBuilder private var alertsSection: some View {
        if !store.activeAlerts.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Alerts")
                        .font(.system(.headline, design: .rounded).weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                    Spacer(minLength: 8)
                    if store.activeAlerts.count > 3 {
                        Button("View all") { showAlerts = true }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyTheme.accent)
                            .accessibilityIdentifier("andy-alerts-view-all")
                    }
                }
                ForEach(Array(store.activeAlerts.prefix(3))) { alert in
                    AndyAlertCard(alert: alert, compact: true)
                }
            }
        }
    }

    @ViewBuilder private var workSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("Work")
                    .font(.system(.headline, design: .rounded).weight(.semibold))
                    .foregroundStyle(AndyTheme.text)
                Spacer(minLength: 8)
            }

            HStack(spacing: 6) {
                ForEach(AndyActivityFilter.allCases) { item in
                    let selected = filter == item
                    Button {
                        filter = item
                    } label: {
                        Text(item.title)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(selected ? AndyTheme.accent : AndyTheme.muted)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 34)
                            .background(selected ? AndyTheme.accent.opacity(0.12) : Color.clear, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-filter-\(item.rawValue)")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
                Spacer(minLength: 0)
            }
            .padding(4)
            .background(AndyTheme.surface, in: Capsule())
            .overlay(Capsule().strokeBorder(AndyTheme.border.opacity(0.7), lineWidth: 0.75))
            .accessibilityIdentifier("andy-activity-filter")

            if visibleRuns.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "checkmark.circle")
                        .font(.title2)
                        .foregroundStyle(AndyTheme.healthy)
                        .accessibilityHidden(true)
                    Text(emptyTitle)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                    Text("Runs appear here while Andy is working and after they finish.")
                        .font(.caption)
                        .foregroundStyle(AndyTheme.muted)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 34)
                .andyCard(radius: 20)
                .accessibilityIdentifier("andy-activity-empty")
            } else {
                ForEach(visibleRuns) { run in
                    VStack(alignment: .leading, spacing: 10) {
                        AndyRunCard(run: run)
                        if let approval = run.approval {
                            AndyApprovalCard(approval: approval, compact: true)
                        }
                    }
                }
            }
        }
    }

    private var emptyTitle: String {
        switch filter {
        case .all: return "Nothing running"
        case .needsYou: return "You are all caught up"
        case .running: return "Andy is not working on anything"
        case .done: return "No finished runs yet"
        }
    }
}

private struct AndyRunCard: View {
    @EnvironmentObject private var store: AndyStore
    let run: AndyRun

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: run.status.symbol)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(run.status.color)
                    .frame(width: 34, height: 34)
                    .background(run.status.color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(run.title)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(AndyTheme.text)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("andy-run-title-\(run.id)")
                    Text(run.threadTitle)
                        .font(.caption)
                        .foregroundStyle(AndyTheme.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 4) {
                    AndyStatusPill(status: run.status)
                    Text(AndyFormat.relative(run.updatedAt))
                        .font(.caption2)
                        .foregroundStyle(AndyTheme.muted)
                }
            }

            if !run.progress.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(run.progress) { step in
                        HStack(alignment: .top, spacing: 7) {
                            Image(systemName: step.state.symbol)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(step.state.color)
                                .frame(width: 16)
                                .accessibilityHidden(true)
                            Text(step.label)
                                .font(.caption)
                                .foregroundStyle(step.state == .running ? AndyTheme.text : AndyTheme.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("\(step.label), \(stepAccessibility(step.state))")
                    }
                }
                .padding(.leading, 2)
            }

            if let error = run.errorMessage, !error.isEmpty {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(AndyTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if run.status.isActive {
                HStack {
                    Spacer()
                    Button {
                        store.stop(runID: run.id)
                    } label: {
                        Label(run.status == .stopping ? "Stopping" : "Stop run", systemImage: "stop.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyTheme.danger)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 34)
                            .background(AndyTheme.danger.opacity(0.09), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(run.status == .stopping)
                    .accessibilityIdentifier("andy-stop-\(run.id)")
                }
            }
        }
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 20)
    }

    private func stepAccessibility(_ state: AndyStepState) -> String {
        switch state {
        case .pending: return "pending"
        case .running: return "in progress"
        case .done: return "done"
        case .failed: return "failed"
        case .stopped: return "stopped"
        }
    }
}
