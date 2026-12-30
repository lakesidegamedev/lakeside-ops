import Foundation

/// The few lines a widget shows.
struct AndyGlance: Codable, Equatable {
    struct Item: Codable, Equatable {
        let threadId: String
        let title: String
        let detail: String
        let state: String

        var waiting: Bool { state == "waiting" }
    }

    var waiting: Int
    var running: Int
    var alerts: Int
    var items: [Item]

    static let quiet = AndyGlance(waiting: 0, running: 0, alerts: 0, items: [])
    static let sample = AndyGlance(waiting: 1, running: 1, alerts: 0, items: [
        Item(threadId: "", title: "Release readiness", detail: "Merge the tested revision?", state: "waiting"),
        Item(threadId: "", title: "Turn health check", detail: "Reading the worker log", state: "running")
    ])

    static func decode(_ data: Data) -> AndyGlance? { try? JSONDecoder().decode(AndyGlance.self, from: data) }

    var headline: String {
        if waiting > 0 { return waiting == 1 ? "One needs you" : "\(waiting) need you" }
        if running > 0 { return running == 1 ? "One moving" : "\(running) moving" }
        if alerts > 0 { return alerts == 1 ? "One alert" : "\(alerts) alerts" }
        return "All quiet"
    }

    enum Outcome: Equatable { case ready(AndyGlance), signedOut, unreachable }

    static func fetch() async -> Outcome {
        guard let session = AndyCredentialStore.load() else { return .signedOut }
        guard var parts = URLComponents(string: session.server), parts.scheme == "https" else { return .signedOut }
        parts.path = "/app/v1/glance"
        parts.query = nil
        guard let url = parts.url else { return .signedOut }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
        request.setValue("Andy (iOS widget)", forHTTPHeaderField: "User-Agent")
        guard let (data, response) = try? await URLSession(configuration: .ephemeral).data(for: request),
              let http = response as? HTTPURLResponse else { return .unreachable }
        if http.statusCode == 401 { return .signedOut }
        guard http.statusCode == 200, let glance = decode(data) else { return .unreachable }
        return .ready(glance)
    }
}
