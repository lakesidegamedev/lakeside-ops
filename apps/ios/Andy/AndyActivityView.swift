import SwiftUI

struct AndyActivityView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var filter: AndyActivityFilter = .all

    private var visibleRuns: [AndyRun] {
        store.filteredRuns(filter)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    summary
                    Picker("Activity filter", selection: $filter) {
                        ForEach(AndyActivityFilter.allCases) { item in
                            Text(item.title).tag(item)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("andy-activity-filter")

                    if visibleRuns.isEmpty {
                        VStack(spacing: 10) {
                            Image(systemName: "checkmark.circle")
                                .font(.title2)
                                .foregroundStyle(AndyTheme.muted)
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
                        .padding(.vertical, 44)
                        .accessibilityIdentifier("andy-activity-empty")
                    } else {
                        ForEach(visibleRuns) { run in
                            VStack(alignment: .leading, spacing: 10) {
                                AndyRunCard(run: run)
                                if let approval = run.approval {
                                    AndyApprovalCard(approval: approval, compact: true)
                                }
                            }
                            .accessibilityIdentifier("andy-run-\(run.id)")
                        }
                    }
                }
                .padding(16)
            }
            .andyScreen()
            .navigationTitle("Activity")
            .navigationBarTitleDisplayMode(.large)
        }
    }

    private var summary: some View {
        HStack(spacing: 10) {
            summaryTile(
                value: store.needsYouCount,
                label: "Needs you",
                color: store.needsYouCount > 0 ? AndyTheme.warning : AndyTheme.muted,
                symbol: "hand.raised.fill"
            )
            .accessibilityIdentifier("andy-summary-needs-you")
            summaryTile(
                value: store.runningCount,
                label: "Running",
                color: store.runningCount > 0 ? AndyTheme.accent : AndyTheme.muted,
                symbol: "gearshape.2.fill"
            )
            .accessibilityIdentifier("andy-summary-running")
        }
    }

    private func summaryTile(value: Int, label: String, color: Color, symbol: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.callout.weight(.semibold))
                .foregroundStyle(color)
                .frame(width: 34, height: 34)
                .background(color.opacity(0.13), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("\(value)")
                    .font(.system(.title2, design: .rounded).weight(.bold))
                    .monospacedDigit()
                    .foregroundStyle(AndyTheme.text)
                Text(label)
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 18)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label): \(value)")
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
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                AndyStatusPill(status: run.status)
                Spacer(minLength: 8)
                Text(AndyFormat.relative(run.updatedAt))
                    .font(.caption2)
                    .foregroundStyle(AndyTheme.muted)
            }

            VStack(alignment: .leading, spacing: 3) {
                Text(run.title)
                    .font(.headline)
                    .foregroundStyle(AndyTheme.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("andy-run-title-\(run.id)")
                Text(run.threadTitle)
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(1)
            }

            if !run.progress.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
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
                    Button(run.status == .stopping ? "Stopping" : "Stop run") {
                        store.stop(runID: run.id)
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.danger)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                    .background(AndyTheme.danger.opacity(0.10), in: Capsule())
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
