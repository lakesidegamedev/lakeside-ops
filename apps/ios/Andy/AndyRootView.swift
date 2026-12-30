import SwiftUI
import WidgetKit

struct AndyRootView: View {
    @EnvironmentObject private var store: AndyStore
    @StateObject private var voice = AndyVoice()
    @StateObject private var desktop = AndyDesktop()
    @ObservedObject private var launch = AndyLaunch.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if store.restoring {
                AndyVeil(moving: true)
                AndyOrb(size: 150, energy: 0.3)
                    .accessibilityElement()
                    .accessibilityLabel("Connecting to Andy")
            } else if store.connected {
                connected
            } else {
                AndyConnectView()
            }
        }
        .foregroundStyle(AndyTheme.text)
        .tint(AndyTheme.accent)
        .environmentObject(voice)
        .environmentObject(desktop)
        .task {
            // The copy on this phone can already be on screen, with a link waiting.
            follow()
            await store.restore()
        }
        .task(id: "\(scenePhase)-\(store.connected)") {
            guard scenePhase == .active, store.connected, !store.fixtureMode else { return }
            while !Task.isCancelled {
                if !store.loadingOverview {
                    await store.refreshAlerts()
                    await store.refreshRuns()
                }
                try? await Task.sleep(for: .seconds(20))
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "andy-name" {
                guard let name = store.name(at: url) else { return .discarded }
                AndyHaptics.light()
                AndyPresent.card(name) { [store] question in Task { await store.send(question) } }
                return .handled
            }
            guard url.scheme == "https" || url.scheme == "http" else { return .systemAction }
            AndyPresent.page(url)
            return .handled
        })
        .onOpenURL { launch.open($0) }
        .onChange(of: launch.target) { _, _ in follow() }
        .onChange(of: store.connected) { _, on in
            if on { follow() } else {
                voice.end()
                desktop.pinned = false
                desktop.close()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                // A spoken conversation carries on with the screen off.
                if voice.state == .off { store.stepAway() }
                WidgetCenter.shared.reloadAllTimelines()
            } else if phase == .active {
                store.comeBack()
            }
        }
    }

    private var energy: Double { store.currentRun.map { $0.status == .waiting ? 0.1 : 0.45 } ?? 0 }

    private var connected: some View {
        ZStack {
            AndyVeil(
                energy: energy,
                warm: store.currentRun?.status == .waiting ? 0.7 : 0,
                moving: false
            )
            Group {
                if let thread = store.currentThread {
                    AndyChatView(thread: thread).id(store.viewID(thread.id)).transition(.opacity)
                } else {
                    AndyHomeView().transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: store.selectedThreadID)

            if desktop.pinned, store.panel != .desktop {
                AndyDesktopFloating()
                    .padding(.top, 62)
                    .padding(.trailing, 16)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                    .zIndex(2)
            }
            if store.panel == .threads {
                AndyThreadsView()
                    .transition(reduceMotion ? .opacity : .move(edge: .leading))
                    .zIndex(3)
            }
            if voice.active, !voice.docked {
                AndyVoiceView().transition(.opacity).zIndex(4)
            }
            if let toast = store.statusToast {
                Text(toast)
                    .font(.footnote.weight(.medium))
                    .lineLimit(2)
                    .padding(.horizontal, 17)
                    .padding(.vertical, 11)
                    .andyGlass(radius: 21)
                    .padding(.top, 58)
                    .padding(.horizontal, 30)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
                    .zIndex(5)
            }
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.34), value: store.panel)
        .animation(.easeInOut(duration: 0.28), value: voice.active && !voice.docked)
        .animation(.snappy(duration: 0.3), value: store.statusToast)
        .fullScreenCover(isPresented: shows(.desktop)) {
            AndyDesktopControl().environmentObject(store).environmentObject(desktop)
        }
        .sheet(item: sheet) { panel in
            Group {
                switch panel {
                case .activity: AndyActivityView()
                case .settings: AndySettingsView()
                case .review: AndyReviewSheet()
                default: AndyAlertsSheet()
                }
            }
            .environmentObject(store)
            .foregroundStyle(AndyTheme.text)
            .presentationBackground(AndyTheme.background)
            .presentationCornerRadius(34)
            .presentationDragIndicator(.visible)
        }
    }

    private func shows(_ panel: AndyPanel) -> Binding<Bool> {
        Binding(get: { store.panel == panel }, set: { if !$0, store.panel == panel { store.panel = nil } })
    }

    private var sheet: Binding<AndyPanel?> {
        Binding(
            get: { store.panel.flatMap { [.activity, .settings, .alerts, .review].contains($0) ? $0 : nil } },
            set: { if $0 == nil, store.panel != .threads, store.panel != .desktop { store.panel = nil } }
        )
    }

    /// Links and shortcuts wait until the app is connected, then go.
    private func follow() {
        guard store.connected, let target = launch.target else { return }
        launch.target = nil
        switch target {
        case .voice:
            store.panel = nil
            Task { await voice.start(with: store) }
        case .compose: store.goHome(compose: true)
        case .desktop: store.panel = .desktop
        case .thread(let id):
            Task {
                if !store.threads.contains(where: { $0.id == id }) { await store.refreshAll() }
                store.openThread(id)
            }
        }
    }
}
