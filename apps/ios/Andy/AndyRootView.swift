import SwiftUI

struct AndyRootView: View {
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        Group {
            if store.connected {
                ZStack {
                    AndyAmbientBackground()
                    switch store.selectedTab {
                    case .chat:
                        AndyChatView()
                    case .activity:
                        AndyActivityView()
                    case .settings:
                        AndySettingsView()
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 8) {
                    AndyDock(selection: $store.selectedTab)
                        .padding(.horizontal, 10)
                }
            } else {
                AndyConnectView()
            }
        }
    }
}
