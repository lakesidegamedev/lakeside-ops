import SwiftUI

/// What opens first: Andy, one sentence on how things stand, and at most three
/// rows. Nothing here appears unless it is moving or needs an answer.
struct AndyHomeView: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.verticalSizeClass) private var height
    /// The room there is without the keyboard.
    @State private var tallest: CGFloat = 0

    private var moving: [AndyRun] {
        store.runs.filter { $0.status == .running || $0.status == .queued || $0.status == .stopping }.sorted { $0.startedAt < $1.startedAt }
    }

    var body: some View {
        GeometryReader { area in
            let compact = tallest > 0 && area.size.height < tallest * 0.75
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 0)
                    hero(size: min(232, max(tallest, area.size.height) * 0.36), compact: compact)
                    Spacer(minLength: 18)
                    if !compact { rows.transition(.opacity) }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 14)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity, minHeight: area.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .animation(AndyMotion.settle, value: compact)
            .onChange(of: area.size, initial: true) { old, new in
                tallest = old.width == new.width ? max(tallest, new.height) : new.height
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack {
                AndyRoundButton(symbol: "line.3.horizontal", label: "Threads", identifier: "andy-threads") { store.panel = .threads }
                Spacer()
                if store.connection?.isPreview == true {
                    Text("Preview data").font(.footnote).foregroundStyle(AndyTheme.muted).accessibilityIdentifier("andy-connection-mode")
                    Spacer()
                }
                AndyRoundButton(symbol: "display", label: "Desktop", identifier: "andy-open-desktop") { store.panel = .desktop }
            }
            .padding(.horizontal, 16)
            .padding(.top, 2)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { AndyComposer(drafts: store.drafts, threadID: nil, placeholder: store.fresh && store.capabilities.mainChat ? "Start a side chat" : "Ask Andy") }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-home")
    }

    @ViewBuilder private func hero(size: CGFloat, compact: Bool) -> some View {
        let lines = AndyHeadline.lines(moving: moving.count, waiting: store.needsYouCount, alerts: store.alertCount)
        VStack(spacing: 6) {
            if height != .compact {
                // Shrinking the picture, not the drawing, keeps the keyboard smooth.
                AndyOrb(size: size, energy: moving.isEmpty ? 0.05 : 0.4, warm: store.needsYouCount > 0 ? 0.18 : 0, storm: moving.map(\.storm).max() ?? 0)
                    .scaleEffect(compact ? 0.45 : 1)
                    .frame(width: size, height: compact ? size * 0.45 : size)
            }
            VStack(spacing: 2) {
                Text(lines.0)
                Text(lines.1).foregroundStyle(AndyTheme.muted)
            }
            .font(.system(size: 29, weight: .regular))
            .tracking(-0.8)
            .multilineTextAlignment(.center)
            .minimumScaleFactor(0.7)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("andy-headline")
        }
    }

    @ViewBuilder private var rows: some View {
        let approvals = store.desk.ultra == true ? [] : Array(store.needs.prefix(2))
        let running = Array(moving.prefix(max(0, 3 - approvals.count - (store.alertCount > 0 ? 1 : 0))))
        VStack(spacing: 9) {
            ForEach(approvals, id: \.thing) { approval in
                row(ring: .waiting, title: threadTitle(approval.threadID, else: approval.smart.kindLabel), detail: approval.smart.headline, identifier: "andy-home-approval-\(approval.id)") {
                    Text("Review")
                        .font(.footnote.weight(.semibold)).foregroundStyle(AndyTheme.onPrimary)
                        .padding(.horizontal, 15).frame(height: 34).background(AndyTheme.primary, in: Capsule())
                } action: { store.review(approval) }
            }
            ForEach(running) { run in
                row(ring: run.status, title: threadTitle(run.threadID, else: run.title), detail: run.doing, identifier: "andy-home-run-\(run.id)") {
                    AndyElapsed(since: run.startedAt).font(.footnote).foregroundStyle(AndyTheme.muted)
                } action: { store.openRun(run) }
            }
            if let alert = store.activeAlerts.first {
                Button { store.panel = .alerts } label: {
                    HStack(spacing: 13) {
                        Image(systemName: "exclamationmark.triangle").font(.system(size: 15)).frame(width: 18)
                            .foregroundStyle(alert.severity == .critical ? AndyTheme.danger : AndyTheme.warning)
                        Text(store.alertCount > 1 ? "\(store.alertCount) alerts" : alert.title).font(.subheadline).lineLimit(1)
                        Spacer(minLength: 6)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(AndyTheme.muted)
                    }
                    .padding(.horizontal, 17)
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
                    .andyCard(radius: 24)
                }
                .buttonStyle(AndyPress())
                .accessibilityIdentifier("andy-alert-chip")
            }
            if approvals.isEmpty, moving.isEmpty, store.activeAlerts.isEmpty, let last = store.rootThreads.first {
                row(ring: nil, title: last.title, detail: last.preview, identifier: "andy-home-last") {
                    TimelineView(.everyMinute) { context in
                        Text(AndyFormat.stamp(last.updatedAt, now: context.date)).font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                } action: { store.openThread(last.id) }
            }
        }
    }

    private func threadTitle(_ id: String, else fallback: String) -> String {
        store.threads.first { $0.id == id }?.title ?? (fallback.isEmpty ? "Andy" : fallback)
    }

    private func row<Trailing: View>(
        ring: AndyRunStatus?, title: String, detail: String, identifier: String,
        @ViewBuilder trailing: () -> Trailing, action: @escaping () -> Void
    ) -> some View {
        Button {
            AndyHaptics.light()
            action()
        } label: {
            HStack(spacing: 13) {
                if ring != nil { AndyStateRing(status: ring) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.callout.weight(.semibold)).lineLimit(1)
                    Text(detail).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
                Spacer(minLength: 8)
                trailing()
            }
            .padding(.leading, 17)
            .padding(.trailing, 14)
            .frame(minHeight: 62)
            .contentShape(Rectangle())
            .andyCard(radius: 24)
        }
        .buttonStyle(AndyPress(depth: 0.98, opens: true))
        .accessibilityIdentifier(identifier)
    }
}
