import AppIntents
import SwiftUI

/// Where a widget tap, a link or Siri asked the app to go.
@MainActor
final class AndyLaunch: ObservableObject {
    enum Target: Equatable { case voice, compose, desktop, thread(String) }

    static let shared = AndyLaunch()
    @Published var target: Target?

    func open(_ url: URL) {
        guard url.scheme == "andy" else { return }
        switch url.host {
        case "voice": target = .voice
        case "new": target = .compose
        case "desktop": target = .desktop
        case "thread":
            let id = url.lastPathComponent
            if id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }), !id.isEmpty { target = .thread(id) }
        default: break
        }
    }
}

struct TalkToAndyIntent: AppIntent {
    static var title: LocalizedStringResource = "Talk to Andy"
    static var description = IntentDescription("Opens Andy already listening.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        AndyLaunch.shared.target = .voice
        return .result()
    }
}

struct AndyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkToAndyIntent(),
            phrases: ["Talk to \(.applicationName)", "Ask \(.applicationName)", "Open \(.applicationName) voice"],
            shortTitle: "Talk to Andy",
            systemImageName: "waveform"
        )
    }
}
