import LakesideCore
import SwiftUI
import UIKit
import UserNotifications

/// What the phone hears from Andy while the app is closed: alerts when something needs the reader. Cards on the Lock
/// Screen have tokens of their own, which `AndyJobs` hands over.
@MainActor
final class AndyPush: ObservableObject {
    static let shared = AndyPush()
    private static let key = "andy-notify"

    @Published private(set) var refused = false
    @Published private(set) var on = UserDefaults.standard.object(forKey: AndyPush.key) as? Bool ?? true
    private weak var store: AndyStore?
    private var token: String?
    private var told: String?

    /// Called whenever the app is in front and connected. Asking the phone again costs nothing once it was answered.
    func follow(_ store: AndyStore) async {
        self.store = store
        guard !store.fixtureMode, store.connected, store.capabilities.push else { return }
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        guard on else { return }
        refused = ((try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false) == false
        guard !refused else { return }
        UIApplication.shared.registerForRemoteNotifications()
        await send()
    }

    func set(_ now: Bool) {
        on = now
        UserDefaults.standard.set(now, forKey: Self.key)
        guard let store else { return }
        told = nil
        Task {
            if now { await follow(store) } else {
                await store.forgetPhone()
                badge(0)
            }
        }
    }

    func received(_ data: Data) {
        token = Self.hex(data)
        Task { await send() }
    }

    /// The number on the app's icon is what waits for an answer.
    func badge(_ count: Int) {
        UNUserNotificationCenter.current().setBadgeCount(count, withCompletionHandler: nil)
    }

    private func send() async {
        guard let token, let store, on, told != token else { return }
        if await store.registerPhone(token: token) { told = token }
    }

    /// Signed out here, so the next sign-in registers again.
    func forget() {
        told = nil
        badge(0)
    }

    nonisolated static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}

final class AndyAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in AndyPush.shared.received(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    /// The open app already shows what needs an answer.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let link = (response.notification.request.content.userInfo["open"] as? String).flatMap(URL.init(string:))
        Task { @MainActor in
            if let link { AndyLaunch.shared.open(link) }
            completionHandler()
        }
    }
}

/// Keeps the registration and the number on the icon right while the app is in front.
struct AndyPushWatch: ViewModifier {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        let count = store.connected && store.capabilities.push ? store.deskNow.needs.count : 0
        content
            .task(id: "\(scenePhase == .active)-\(store.connected)-\(store.capabilities.push)") {
                guard scenePhase == .active else { return }
                if store.connected { await AndyPush.shared.follow(store) } else if !store.restoring { AndyPush.shared.forget() }
            }
            .onChange(of: count) { _, now in
                if scenePhase == .active, !store.fixtureMode, AndyPush.shared.on { AndyPush.shared.badge(now) }
            }
    }
}
