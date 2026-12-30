import SwiftUI

/// All of Andy's recent work in one list, newest first.
struct AndyActivityView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var filter: AndyActivityFilter = .all

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 11) {
                AndySheetHeader(title: "All work")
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
