import ActivityKit
import SwiftUI
import UIKit

/// Keeps the Lock Screen in step with Andy's work. The server cannot send Apple
/// pushes for this app, so it is only current while the app runs. A card that
/// can no longer be kept current is taken away, and is back when the app is.
@MainActor
final class AndyJobs {
    static let shared = AndyJobs()
    private static let believed: TimeInterval = 75
    private var shown: [String: AndyJobState] = [:]
    private var busy = false
    private var again = false
    private var trail: Task<Void, Never>?
    private var hold = UIBackgroundTaskIdentifier.invalid

    private var live: [Activity<AndyJobAttributes>] {
        Activity<AndyJobAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
    }

    var showing: Set<String> { Set(live.map(\.attributes.runID)) }

    func sync(_ store: AndyStore, leavingApp: Bool = false) async {
        guard !store.fixtureMode else { return }
        guard store.connected else {
            if !store.restoring { await endAll() }
            return
        }
        // Until the server has answered, this phone does not know what is running.
        guard store.heardRuns else { return }
        guard !busy else {
            again = true
            return
        }
        busy = true
        repeat {
            again = false
            await update(store, leavingApp: leavingApp)
        } while again
        busy = false
    }

    private func update(_ store: AndyStore, leavingApp: Bool) async {
        let current = live
        let now = Date()
        let cards = AndyJobPlan.cards(
            runs: store.runs, showing: Set(current.map(\.attributes.runID)), now: now, leavingApp: leavingApp,
            title: { run in store.threads.first { $0.id == run.threadID }?.title ?? (run.threadTitle.isEmpty ? run.title : run.threadTitle) },
            reply: { run in store.messages[run.threadID]?.last { $0.role == .andy && $0.runID == run.id && !$0.text.isEmpty }?.text }
        )
        for activity in current where !cards.contains(where: { $0.runID == activity.attributes.runID }) {
            await activity.end(nil, dismissalPolicy: .immediate)
            shown[activity.attributes.runID] = nil
        }
        for card in cards {
            if let activity = current.first(where: { $0.attributes.runID == card.runID }) {
                await refresh(activity, card, store: store, now: now)
            } else if !card.over, UIApplication.shared.applicationState != .background, ActivityAuthorizationInfo().areActivitiesEnabled {
                let attributes = AndyJobAttributes(runID: card.runID, threadID: card.threadID, startedAt: card.startedAt.timeIntervalSince1970)
                // It can be refused, for example when too many are showing. The work itself does not depend on it.
                if (try? Activity<AndyJobAttributes>.request(attributes: attributes, content: content(card.state, now: now), pushType: nil)) != nil {
                    shown[card.runID] = card.state
                }
            }
        }
    }

    private func refresh(_ activity: Activity<AndyJobAttributes>, _ card: AndyJobCard, store: AndyStore, now: Date) async {
        if card.over {
            // Whoever is looking at the answer needs no card about it.
            let watching = UIApplication.shared.applicationState == .active && store.selectedThreadID == card.threadID && store.panel == nil
            await activity.end(ActivityContent(state: card.state, staleDate: nil), dismissalPolicy: watching || AndyJobPlan.goesOn(card, runs: store.runs) ? .immediate : .after(now.addingTimeInterval(15 * 60)))
            shown[card.runID] = nil
            return
        }
        // Without a connection there is no news, and the card has to be allowed to grow old.
        guard !store.offline else { return }
        if let last = shown[card.runID], last.looks(like: card.state), now.timeIntervalSince1970 - last.heardAt < 25 { return }
        await activity.update(content(card.state, now: now))
        shown[card.runID] = card.state
    }

    private func content(_ state: AndyJobState, now: Date) -> ActivityContent<AndyJobState> {
        ActivityContent(state: state, staleDate: now.addingTimeInterval(Self.believed), relevanceScore: state.phase == .waiting ? 100 : 50)
    }

    func endAll() async {
        trail?.cancel()
        for activity in Activity<AndyJobAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
        shown = [:]
    }

    /// The phone allows the app a short while after it is left. That is enough to show how many jobs end.
    func follow(_ store: AndyStore) {
        trail?.cancel()
        guard !store.fixtureMode, !showing.isEmpty else { return }
        release()
        hold = UIApplication.shared.beginBackgroundTask {
            Task { @MainActor in
                AndyJobs.shared.trail?.cancel()
                await AndyJobs.shared.leave()
                AndyJobs.shared.release()
            }
        }
        let mine = hold
        trail = Task { [weak self] in
            defer { if self?.hold == mine { self?.release() } }
            let until = Date().addingTimeInterval(24)
            while Date() < until, !Task.isCancelled, UIApplication.shared.applicationState != .active {
                guard let self, !self.showing.isEmpty else { return }
                var heard = !store.isAway
                for runID in self.showing where await store.peek(runID: runID) { heard = true }
                // Without news the card is not touched. It goes away with the rest below.
                if heard, !Task.isCancelled { await self.sync(store) }
                try? await Task.sleep(for: .seconds(4))
            }
            // Nobody is left to change what it says, so an old line is not left standing there.
            if !Task.isCancelled, UIApplication.shared.applicationState != .active { await self?.leave() }
        }
    }

    /// Takes away the cards of work that goes on. What ended stays for a while, because that is still true.
    private func leave() async {
        for activity in live {
            await activity.end(nil, dismissalPolicy: .immediate)
            shown[activity.attributes.runID] = nil
        }
    }
}

extension AndyJobs {
    fileprivate func release() {
        guard hold != .invalid else { return }
        UIApplication.shared.endBackgroundTask(hold)
        hold = .invalid
    }
}

/// Watches the work from the top of the app.
struct AndyJobWatch: ViewModifier {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.scenePhase) private var scenePhase

    private var busy: Bool { store.runs.contains { $0.status.isActive && !$0.id.hasPrefix("run_pending_") } }

    func body(content: Content) -> some View {
        content
            .task(id: "\(busy)-\(store.connected)-\(store.heardRuns)") {
                repeat {
                    // Away from the app only what was asked for by hand is news.
                    if !store.isAway { await AndyJobs.shared.sync(store) }
                    try? await Task.sleep(for: .seconds(3))
                } while busy && !Task.isCancelled
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .inactive {
                    Task { await AndyJobs.shared.sync(store, leavingApp: true) }
                } else if phase == .background {
                    AndyJobs.shared.follow(store)
                }
            }
    }
}
