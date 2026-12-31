import SwiftUI

/// All of Andy's recent work in one list, newest first.
struct AndyActivityView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var filter: AndyActivityFilter = .all

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 11) {
                AndySheetHeader(title: "All work")
                if store.showsStudio { AndySmokeCard() }
                filters
                let runs = store.filteredRuns(filter)
                if runs.isEmpty {
                    Text(empty).font(.subheadline).foregroundStyle(AndyTheme.muted).padding(.vertical, 20).accessibilityIdentifier("andy-activity-empty")
                }
                ForEach(runs) { AndyRunCard(run: $0) }
            }
            .padding(16)
        }
        .refreshable { await store.refreshRuns() }
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
                ForEach(AndyActivityFilter.allCases) { item in
                    let on = filter == item
                    Button(item.title) { filter = item }
                        .buttonStyle(AndyPill(solid: on))
                        .accessibilityIdentifier("andy-filter-\(item.rawValue)")
                        .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
        .padding(.bottom, 4)
    }

    private var empty: String {
        switch filter {
        case .all: return "Nothing yet."
        case .needsYou: return "Nothing needs you."
        case .running: return "Andy is not working on anything."
        case .done: return "Nothing finished yet."
        }
    }
}

private struct AndyRunCard: View {
    @EnvironmentObject private var store: AndyStore
    let run: AndyRun
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            Button { withAnimation(AndyMotion.quick) { open.toggle() } } label: {
                HStack(alignment: .firstTextBaseline, spacing: 11) {
                    AndyStateRing(status: run.status, size: 16)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(run.title).font(.callout.weight(.medium)).lineLimit(open ? 6 : 2).multilineTextAlignment(.leading)
                            .accessibilityIdentifier("andy-run-title-\(run.id)")
                        TimelineView(.everyMinute) { context in
                            Text("\(run.status.title), \(AndyFormat.relative(run.updatedAt, now: context.date))").font(.footnote).foregroundStyle(AndyTheme.muted)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            if let error = run.errorMessage, !error.isEmpty {
                Text(error).font(.footnote).foregroundStyle(AndyTheme.danger).fixedSize(horizontal: false, vertical: true)
            }
            if open {
                AndyStepList(steps: run.progress, collapsed: 8)
                HStack(spacing: 8) {
                    if store.threads.contains(where: { $0.id == run.threadID }) {
                        Button("Open thread") { store.openThread(run.threadID) }.buttonStyle(AndyPill())
                    } else if run.approval != nil {
                        Button("Review") { store.openRun(run) }.buttonStyle(AndyPill())
                    }
                    if run.status.isActive {
                        Button("Stop") { store.stop(runID: run.id) }
                            .buttonStyle(AndyPill(solid: false))
                            .disabled(run.status == .stopping)
                            .accessibilityIdentifier("andy-stop-\(run.id)")
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 24)
    }
}

/// Compact live health check card inside All work with one-tap smoke check.
private struct AndySmokeCard: View {
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        let running = store.runs.filter { $0.status.isActive }.count
        let waiting = store.runs.filter { $0.status == .waiting }.count
        let activeAlerts = store.alerts.filter { $0.dismissedAt == nil }.count
        let activeWatches = store.watches.count

        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text("Release and studio health")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Button {
                    AndyHaptics.light()
                    store.panel = nil
                    store.askAndy(prompt: "Run a quick post-release smoke check: confirm web, worker, turn health, open alerts, and whether anything needs me.")
                } label: {
                    Label("Smoke check", systemImage: "checkmark.shield")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(AndyPill(solid: false))
                .accessibilityIdentifier("andy-smoke-check")
            }
            HStack(spacing: 8) {
                tile("Running", running, tint: running > 0 ? AndyTheme.accent : AndyTheme.muted)
                tile("Needs you", waiting, tint: waiting > 0 ? AndyTheme.warning : AndyTheme.muted)
                tile("Alerts", activeAlerts, tint: activeAlerts > 0 ? AndyTheme.danger : AndyTheme.healthy)
                tile("Watches", activeWatches, tint: AndyTheme.muted)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 22)
    }

    private func tile(_ label: String, _ value: Int, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(value)")
                .font(.headline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(tint)
            Text(label)
                .font(.caption2)
                .foregroundStyle(AndyTheme.muted)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
