import SwiftUI

@main
struct AndyApp: App {
    @StateObject private var store: AndyStore
    @AppStorage("andy-appearance") private var appearance = AndyAppearance.system.rawValue

    init() {
        let arguments = ProcessInfo.processInfo.arguments
        let fixtures = arguments.contains("--uitest-fixtures") || arguments.contains("--fixtures")
        _store = StateObject(wrappedValue: AndyStore(fixtures: fixtures))
    }

    var body: some Scene {
        WindowGroup {
            AndyRootView()
                .environmentObject(store)
                .preferredColorScheme(colorScheme)
        }
    }

    private var colorScheme: ColorScheme? {
        AndyAppearance(rawValue: appearance)?.colorScheme
    }
}
