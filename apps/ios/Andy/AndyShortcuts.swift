import AppIntents
import SwiftUI

/// Where a widget tap, notification, link or Siri asked the app to go.
@MainActor
final class AndyLaunch: ObservableObject {
    enum Target: Equatable {
        case voice, compose, desktop, activity, alerts, settings, usage, smoke
        case thread(String, messageID: String? = nil)
        case approval(String)
    }

    static let shared = AndyLaunch()
    @Published var target: Target?

    func open(_ url: URL) {
        guard url.scheme == "andy" else { return }
        let parts = url.pathComponents.filter { $0 != "/" && !$0.isEmpty }
        switch url.host {
        case "voice": target = .voice
        case "new": target = .compose
        case "desktop": target = .desktop
        case "activity": target = .activity
        case "alerts": target = .alerts
        case "settings": target = .settings
        case "usage": target = .usage
        case "smoke": target = .smoke
        case "approval":
            if let id = parts.first, Self.isSafeID(id) { target = .approval(id) }
        case "thread":
            if let id = parts.first, Self.isSafeID(id) {
                let message = parts.count > 1 && Self.isSafeID(parts[1]) ? parts[1] : nil
                target = .thread(id, messageID: message)
            }
        default: break
        }
    }

    private static func isSafeID(_ value: String) -> Bool {
        !value.isEmpty && value.allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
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
