import SwiftUI

@main
struct AndyApp: App {
    @StateObject private var store: AndyStore
    @AppStorage("andy-look") private var appearance = AndyAppearance.defaultValue

    init() {
        let arguments = ProcessInfo.processInfo.arguments
        let fixtures = arguments.contains("--uitest-fixtures") || arguments.contains("--fixtures")
        _store = StateObject(wrappedValue: AndyStore(fixtures: fixtures))
    }

    var body: some Scene {
        WindowGroup {
            AndyRootView()
                .modifier(AndyJobWatch())
                .modifier(AndyRenaming())
                .environmentObject(store)
                .preferredColorScheme(colorScheme)
        }
    }

    private var colorScheme: ColorScheme? {
        AndyAppearance(rawValue: appearance)?.colorScheme
    }
}
