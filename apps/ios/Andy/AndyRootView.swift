import SwiftUI

struct AndyRootView: View {
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        Group {
            if store.connected {
                ZStack {
                    AndyAmbientBackground()
                    VStack(spacing: 0) {
                        Group {
                            switch store.selectedTab {
                            case .chat:
                                AndyChatView()
                            case .activity:
                                AndyActivityView()
                            case .settings:
                                AndySettingsView()
                            }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        AndyDock(selection: $store.selectedTab)
                            .padding(.horizontal, 10)
                            .padding(.bottom, 8)
                    }
                }
            } else {
                AndyConnectView()
            }
        }
    }
}
