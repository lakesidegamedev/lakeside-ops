import SwiftUI

struct AndyRootView: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if store.restoring {
                ZStack {
                    AndyAmbientBackground()
                    VStack(spacing: 16) {
                        AndyMark(size: 64)
                        ProgressView()
                            .tint(AndyTheme.accent)
                        Text("Reconnecting to Andy")
                            .font(.callout)
                            .foregroundStyle(AndyTheme.muted)
                    }
                }
            } else if store.connected {
                ZStack {
                    AndyAmbientBackground()
                    VStack(spacing: 0) {
                        Group {
                            switch store.selectedTab {
                            case .chat:
                                AndyChatView()
                            case .desktop:
                                AndyDesktopView()
                            case .activity:
                                AndyActivityView()
                            case .settings:
                                AndySettingsView()
                            }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        AndyDock(selection: $store.selectedTab)
                            .padding(.horizontal, 12)
                            .padding(.bottom, 8)
                    }
                }
            } else {
                AndyConnectView()
            }
        }
        .task { await store.restore() }
        .task(id: "\(scenePhase)-\(store.connected)") {
            guard scenePhase == .active, store.connected, !store.fixtureMode else { return }
            while !Task.isCancelled {
                await store.refreshAlerts()
                await store.refreshRuns()
                try? await Task.sleep(for: .seconds(25))
            }
        }
    }
}
