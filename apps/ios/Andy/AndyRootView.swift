import SwiftUI
import WidgetKit

struct AndyRootView: View {
    @EnvironmentObject private var store: AndyStore
    @StateObject private var voice = AndyVoice()
    @StateObject private var reader = AndyReader()
    @StateObject private var desktop = AndyDesktop()
    @ObservedObject private var launch = AndyLaunch.shared
    /// Kept, not watched: it moves on every frame of a drag.
    @State private var drawer = AndyDrawer()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            if store.restoring {
                AndyVeil(moving: true)
                AndyOrb(size: 150, energy: 0.3)
                    .accessibilityElement()
                    .accessibilityLabel("Connecting to Andy")
            } else if store.connected, store.boardOnly {
                AndyVeil(moving: false)
                AndyBoardOnly()
            } else if store.connected {
                connected
            } else {
                AndyConnectView()
            }
        }
        .overlay { AndyUltraGlow(on: store.connected && store.desk.ultra == true).equatable() }
        .foregroundStyle(AndyTheme.text)
        .tint(AndyTheme.accent)
        .environmentObject(voice)
        .environmentObject(reader)
        .onAppear { reader.follow(store, voice: voice) }
        .environmentObject(desktop)
        .environment(\.andyDrawer, drawer)
        .environment(\.andyVoiceReader, reader)
        .task {
            // The copy on this phone can already be on screen, with a link waiting.
            follow()
            await store.restore()
        }
        .task(id: "\(scenePhase)-\(store.connected)") {
            guard scenePhase == .active, store.connected, !store.fixtureMode else { return }
            var pace = AndyPollPace()
            while !Task.isCancelled {
                if let news = await store.pollOnce() { pace.heard(news: news) }
                try? await Task.sleep(for: .seconds(AndyMotion.saving ? pace.wait * 2 : pace.wait))
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "andy-name" {
                guard let name = store.name(at: url) else { return .discarded }
                AndyHaptics.light()
                store.saw("name card", item: name.name)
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
        .onChange(of: store.panel) { _, panel in
            if let panel, [.activity, .alerts, .review, .desktop].contains(panel) { store.saw(panel.rawValue) }
            // The next conversation is drawn first, so the panel leaves without a stutter.
            DispatchQueue.main.async { drawer.go(open: store.panel == .threads) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                // A spoken conversation carries on with the screen off.
                if voice.state == .off, reader.reading == nil { store.stepAway() }
                WidgetCenter.shared.reloadAllTimelines()
            } else if phase == .active {
                store.comeBack()
            }
        }
    }

    private var energy: Double { store.currentRun.map { $0.status == .waiting ? 0.1 : 0.45 } ?? 0 }

    /// The open conversation, or Home.
    private var screen: some View {
        ZStack {
            if let thread = store.currentThread {
                AndyChatView(thread: thread).id(store.viewID(thread.id))
                    .transition(store.openedFromRail ? .opacity : .andyOpen(from: drawer.bloom.anchor(in: drawer.size.height)))
            } else {
                AndyHomeView().transition(.andyOpen(from: .center))
            }
        }
        .animation(AndyMotion.arrive, value: store.selectedThreadID)
        .modifier(AndyDrawerBehind(track: drawer.track))
        .modifier(AndyDrawerRest(drawer: drawer, covered: (voice.active && !voice.docked) || (store.panel != nil && store.panel != .threads)))
        .accessibilityHidden(store.panel == .threads)
        .onChange(of: store.selectedThreadID) { _, now in
            if now != nil { drawer.bloom.open() }
        }
    }

    private var grip: some View {
        AndyDrawerGrip(drawer: drawer, enabled: (store.panel == nil || store.panel == .threads) && (!voice.active || voice.docked)) { open in
            if open {
                if store.panel == nil { store.panel = .threads } else if store.panel != .threads { drawer.go(open: false) }
            } else if store.panel == .threads {
                store.panel = nil
            }
        }
        .accessibilityHidden(true)
    }

    private var connected: some View {
        ZStack {
            AndyVeil(
                energy: energy,
                warm: store.currentRun?.status == .waiting ? 0.7 : 0,
                moving: false
            )
            screen

            if desktop.pinned, store.panel != .desktop {
                AndyDesktopFloating()
                    .padding(.top, 62)
                    .padding(.trailing, 16)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                    .zIndex(2)
            }
            AndyDrawerShade(track: drawer.track).zIndex(3)
            AndyDrawerSlot(drawer: drawer, store: store).zIndex(3.1)
            AndyBloomLayer(bloom: drawer.bloom).zIndex(3.2)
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
                    .transition(.andyDrop)
                    .allowsHitTesting(false)
                    .zIndex(5)
            }
        }
        .animation(AndyMotion.settle, value: voice.active && !voice.docked)
        .animation(AndyMotion.settle, value: store.statusToast)
        .background { grip }
        .task {
            // Once the first screen has settled, the panel is built out of sight.
            try? await Task.sleep(for: .milliseconds(700))
            if !Task.isCancelled { drawer.warm() }
        }
        .fullScreenCover(isPresented: shows(.desktop)) {
            AndyDesktopControl().environmentObject(store).environmentObject(desktop)
        }
        .sheet(item: sheet) { panel in
            Group {
                switch panel {
                case .activity: AndyActivityView()
                case .settings: AndySettingsView(startWithUsage: store.openUsageOnSettings)
                case .review: AndyReviewSheet()
                default: AndyAlertsSheet()
                }
            }
            .environmentObject(store)
            .environmentObject(reader)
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
        case .activity: store.panel = .activity
        case .alerts: store.panel = .alerts
        case .settings:
            store.openUsageOnSettings = false
            store.panel = .settings
        case .usage:
            store.openUsageOnSettings = true
            store.panel = .settings
        case .smoke:
            store.panel = .activity
        case .approval(let id):
            Task {
                if !store.runs.contains(where: { $0.approval?.id == id }) { await store.refreshRuns() }
                if let run = store.runs.first(where: { $0.approval?.id == id }) {
                    store.openRun(run)
                } else {
                    store.panel = .activity
                }
            }
        case .thread(let id, let messageID):
            Task {
                if !store.threads.contains(where: { $0.id == id }) { await store.refreshAll() }
                store.openThread(id, reaching: messageID)
            }
        }
    }
}

/// How much of the glow is wanted while Ultra is on.
enum AndyGlow: String, CaseIterable, Identifiable {
    case off, soft, strong

    static let key = "andy-ultra-glow"
    var id: String { rawValue }
    var title: String { self == .off ? "Off" : self == .soft ? "Soft" : "Strong" }
    var strength: Double { self == .off ? 0 : self == .soft ? 0.5 : 1 }
}

/// Purple along the edges while Ultra is on. Plain gradients that stand still, so they cost nothing while it stays.
private struct AndyUltraGlow: View, Equatable {
    let on: Bool
    @AppStorage(AndyGlow.key) private var glow = AndyGlow.soft.rawValue
    @Environment(\.colorScheme) private var scheme
    private static let purple = Color(red: 0.545, green: 0.36, blue: 0.965)

    static func == (left: AndyUltraGlow, right: AndyUltraGlow) -> Bool { left.on == right.on }

    var body: some View {
        let strength = on ? (AndyGlow(rawValue: glow) ?? .soft).strength * (scheme == .dark ? 1 : 0.75) : 0
        ZStack {
            if strength > 0 { edges.opacity(strength).transition(.opacity) }
        }
        .animation(.easeInOut(duration: 0.9), value: strength)
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var edges: some View {
        ZStack {
            edge(.top).frame(height: 120).frame(maxHeight: .infinity, alignment: .top)
            edge(.bottom).frame(height: 120).frame(maxHeight: .infinity, alignment: .bottom)
            edge(.leading).frame(width: 34).frame(maxWidth: .infinity, alignment: .leading)
            edge(.trailing).frame(width: 34).frame(maxWidth: .infinity, alignment: .trailing)
        }
    }

    private func edge(_ from: UnitPoint) -> some View {
        LinearGradient(
            stops: [.init(color: Self.purple.opacity(0.55), location: 0), .init(color: Self.purple.opacity(0.2), location: 0.3), .init(color: Self.purple.opacity(0), location: 1)],
            startPoint: from, endPoint: UnitPoint(x: 1 - from.x, y: 1 - from.y)
        )
    }
}
