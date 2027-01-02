import Foundation
import LakesideCore
import UIKit

struct AndyServerEvent: Equatable {
    let name: String
    let data: JSONValue
    var id = ""
}

struct AndyAPIError: LocalizedError, Equatable {
    let status: Int
    let code: String
    let message: String
    let retryable: Bool

    var errorDescription: String? { message }
}

private final class AndyNoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

final class AndyAPIClient {
    let baseURL: URL
    let token: String?
    private let redirectDelegate: AndyNoRedirects
    private var transport: URLSession
    #if DEBUG
    /// Tests answer requests themselves.
    static var stand: AnyClass?
    #endif

    init(baseURL: URL, token: String?) {
        self.baseURL = baseURL
        self.token = token
        let delegate = AndyNoRedirects()
        redirectDelegate = delegate
        transport = Self.makeTransport(delegate)
    }

    /// The phone drops connections while the app is away but still offers them
    /// for the next request, which then waits for an answer that never comes.
    func reconnect() {
        let old = transport
        transport = Self.makeTransport(redirectDelegate)
        old.finishTasksAndInvalidate()
    }

    private static func makeTransport(_ delegate: AndyNoRedirects) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 90
        configuration.timeoutIntervalForResource = 6 * 3600
        #if DEBUG
        if let stand { configuration.protocolClasses = [stand] }
        #endif
        return URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }

    deinit {
        transport.invalidateAndCancel()
    }

    private func makeRequest(
        path: String,
        method: String = "GET",
        query: [String: String] = [:],
        body: [String: JSONValue]? = nil,
        idempotencyKey: String? = nil,
        accept: String = "application/json",
        timeout: TimeInterval? = nil
    ) throws -> URLRequest {
        let url = try Endpoint.url(base: baseURL, path: path, query: query)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue("Andy (iOS)", forHTTPHeaderField: "User-Agent")
        request.setValue("people,next,next_do,updates,message,thread,watch,ask_multi,gadget", forHTTPHeaderField: "X-Andy-Draws")
        if let token, !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let idempotencyKey {
            request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(JSONValue.object(body))
        }
        if let timeout {
            request.timeoutInterval = timeout
        }
        return request
    }

    private func message(for value: JSONValue, status: Int) -> AndyAPIError {
        let error = value["error"]
        let code = nonempty(error["code"]) ?? (status == 401 ? "unauthorized" : "request_failed")
        let message = nonempty(error["message"]) ?? "Andy could not complete that request."
        return AndyAPIError(status: status, code: code, message: message, retryable: error["retryable"].bool)
    }

    /// Finishes what was started when the app is left, and tries once more on
    /// a fresh connection when the old one turns out to be gone. Only requests
    /// the server recognises as the same one are repeated.
    private func load(_ request: URLRequest) async throws -> (Data, URLResponse) {
        // Only something being sent is worth finishing after the app is left. Reading happens again anyway.
        guard request.httpMethod != "GET" else { return try await repeated(request) }
        let hold = await UIApplication.shared.beginBackgroundTask()
        defer { Task { @MainActor in UIApplication.shared.endBackgroundTask(hold) } }
        return try await repeated(request)
    }

    private func repeated(_ request: URLRequest) async throws -> (Data, URLResponse) {
        do {
            return try await transport.data(for: request)
        } catch let error as URLError where error.code == .networkConnectionLost {
            guard request.httpMethod == "GET" || request.value(forHTTPHeaderField: "Idempotency-Key") != nil else { throw error }
            return try await transport.data(for: request)
        }
    }

    private func send(_ request: URLRequest) async throws -> JSONValue {
        do {
            let (data, response) = try await load(request)
            guard let http = response as? HTTPURLResponse else {
                throw AndyAPIError(status: 0, code: "network", message: "Andy did not answer.", retryable: true)
            }
            let value = (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
            guard (200..<300).contains(http.statusCode) else {
                throw message(for: value, status: http.statusCode)
            }
            return value
        } catch let error as AndyAPIError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError {
            if error.code == .cancelled || Task.isCancelled { throw CancellationError() }
            throw AndyAPIError(
                status: 0,
                code: "network",
                message: "Could not reach Andy. Check your connection and try again.",
                retryable: true
            )
        } catch {
            throw AndyAPIError(status: 0, code: "network", message: "Could not reach Andy. Try again.", retryable: true)
        }
    }

    static func pair(
        server: URL,
        code: String,
        deviceName: String,
        deviceModel: String,
        appVersion: String
    ) async throws -> JSONValue {
        let client = AndyAPIClient(baseURL: server, token: nil)
        let request = try client.makeRequest(
            path: "/app/v1/pair",
            method: "POST",
            body: [
                "code": .string(code),
                "deviceName": .string(deviceName),
                "deviceModel": .string(deviceModel),
                "appVersion": .string(appVersion)
            ]
        )
        return try await client.send(request)
    }

    func me(timeout: TimeInterval? = nil) async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/me", timeout: timeout))
    }

    func rotateToken() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/auth/rotate", method: "POST", idempotencyKey: UUID().uuidString))
    }

    func revoke() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/auth/revoke", method: "POST", idempotencyKey: UUID().uuidString))
    }

    func registerPhone(token: String) async throws {
        _ = try await send(makeRequest(path: "/app/v1/push/devices", method: "POST", body: ["token": .string(token)], idempotencyKey: UUID().uuidString))
    }

    func forgetPhone() async throws {
        _ = try await send(makeRequest(path: "/app/v1/push/devices", method: "DELETE", idempotencyKey: UUID().uuidString))
    }

    /// The server keeps this card on the Lock Screen current until the work ends.
    func keepCard(runID: String, token: String, kind: String) async throws {
        _ = try await send(makeRequest(path: "/app/v1/push/cards/\(runID)", method: "PUT", body: ["token": .string(token), "kind": .string(kind)], idempotencyKey: UUID().uuidString))
    }

    func threads(cursor: String? = nil, limit: Int = 30) async throws -> JSONValue {
        var query = ["archived": "false", "limit": String(limit)]
        if let cursor, !cursor.isEmpty { query["cursor"] = cursor }
        return try await send(makeRequest(path: "/app/v1/threads", query: query))
    }

    func createThread(title: String, parentThreadID: String? = nil, fullAccess: Bool = false, key: String = UUID().uuidString) async throws -> JSONValue {
        var body: [String: JSONValue] = ["title": .string(title)]
        if fullAccess { body["fullAccess"] = .bool(true) }
        if let parentThreadID, !parentThreadID.isEmpty {
            body["parentThreadId"] = .string(parentThreadID)
        }
        return try await send(
            makeRequest(
                path: "/app/v1/threads",
                method: "POST",
                body: body,
                idempotencyKey: key,
                timeout: 45
            )
        )
    }

    func thread(_ threadID: String) async throws -> JSONValue {
        guard !threadID.isEmpty, threadID.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        return try await send(makeRequest(path: "/app/v1/threads/\(threadID)", timeout: 20))
    }

    func search(_ text: String, cursor: String? = nil, limit: Int = 20) async throws -> JSONValue {
        var query = ["q": String(text.prefix(120)), "limit": String(limit)]
        if let cursor { query["cursor"] = cursor }
        return try await send(makeRequest(path: "/app/v1/search", query: query, timeout: 15))
    }

    func orderThreads(_ ids: [String]) async throws {
        _ = try await send(makeRequest(path: "/app/v1/threads/order", method: "PUT", body: ["ids": .array(ids.map(JSONValue.string))]))
    }

    func mainThread() async throws -> JSONValue { try await send(makeRequest(path: "/app/v1/threads/main")) }

    func startSideThread(parentID: String, card: String, title: String, goal: String, effort: String?, named: Bool) async throws -> JSONValue {
        var body: [String: JSONValue] = ["card": .string(card), "title": .string(title), "goal": .string(goal), "named": .bool(named)]
        if let effort { body["effort"] = .string(effort) }
        return try await send(makeRequest(path: "/app/v1/threads/\(parentID)/cards", method: "POST", body: body, idempotencyKey: UUID().uuidString))
    }

    func patchThread(threadID: String, title: String? = nil, archived: Bool? = nil, fullAccess: Bool? = nil, extra: [String: JSONValue] = [:]) async throws -> JSONValue {
        guard !threadID.isEmpty, threadID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        var body = extra
        if let title { body["title"] = .string(title) }
        if let archived { body["archived"] = .bool(archived) }
        if let fullAccess { body["fullAccess"] = .bool(fullAccess) }
        return try await send(makeRequest(path: "/app/v1/threads/\(threadID)", method: "PATCH", body: body))
    }

    func forkThread(
        threadID: String,
        title: String? = nil,
        copyHistory: Bool = true,
        prompt: String? = nil
    ) async throws -> JSONValue {
        guard !threadID.isEmpty, threadID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        var body: [String: JSONValue] = ["copyHistory": .bool(copyHistory)]
        if let title, !title.isEmpty { body["title"] = .string(title) }
        if let prompt, !prompt.isEmpty { body["prompt"] = .string(prompt) }
        return try await send(
            makeRequest(
                path: "/app/v1/threads/\(threadID)/fork",
                method: "POST",
                body: body,
                idempotencyKey: UUID().uuidString
            )
        )
    }

    func commands() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/commands"))
    }

    func executeCommand(threadID: String, input: String) async throws -> JSONValue {
        guard !threadID.isEmpty, threadID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        return try await send(
            makeRequest(
                path: "/app/v1/threads/\(threadID)/commands",
                method: "POST",
                body: ["input": .string(input)],
                idempotencyKey: UUID().uuidString
            )
        )
    }

    /// The key stays the same for one message, so a second tap can never send it twice.
    func messagePlayer(_ name: String, text: String, threadID: String?, key: String) async throws {
        var body: [String: JSONValue] = ["to": .string(name), "text": .string(text)]
        if let threadID { body["threadId"] = .string(threadID) }
        _ = try await send(makeRequest(path: "/app/v1/player-messages", method: "POST", body: body, idempotencyKey: key))
    }

    func steerRun(runID: String, text: String, key: String = UUID().uuidString) async throws -> JSONValue {
        guard !runID.isEmpty, runID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid run.", retryable: false)
        }
        return try await send(
            makeRequest(
                path: "/app/v1/runs/\(runID)/steer",
                method: "POST",
                body: ["text": .string(text)],
                idempotencyKey: key,
                timeout: 45
            )
        )
    }

    func messages(threadID: String, before: String? = nil, limit: Int = 100) async throws -> JSONValue {
        guard let path = AndyAPI.messagesPath(threadID) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        var query = ["limit": String(limit)]
        if let before, !before.isEmpty { query["before"] = before }
        return try await send(makeRequest(path: path, query: query))
    }

    /// The key names this one message. Sending it again with the same key can never make a second one.
    func sendMessage(threadID: String, text: String, attachments: [String] = [], voice: Bool = false, context: [String: String]? = nil, key: String) async throws -> JSONValue {
        guard let path = AndyAPI.messagesPath(threadID) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        var body: [String: JSONValue] = ["text": .string(text)]
        if !attachments.isEmpty { body["attachments"] = .array(attachments.map { .object(["id": .string($0)]) }) }
        if voice { body["voice"] = .bool(true) }
        if let context { body["context"] = .object(context.mapValues { .string($0) }) }
        return try await send(
            makeRequest(
                path: path,
                method: "POST",
                body: body,
                idempotencyKey: key,
                timeout: 45
            )
        )
    }

    func runs(status: String = "recent", limit: Int = 50) async throws -> JSONValue {
        try await send(
            makeRequest(path: "/app/v1/runs", query: ["status": status, "limit": String(limit)])
        )
    }

    func watches() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/watches"))
    }

    func desk() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/desk"))
    }

    /// Either that what finished was read, or that a suggestion is not wanted now.
    func tellDesk(later card: String? = nil) async throws {
        try await changeDesk(card.map { ["later": .string($0)] } ?? ["seen": .bool(true)])
    }

    func changeDesk(_ body: [String: JSONValue]) async throws {
        _ = try await send(makeRequest(path: "/app/v1/desk", method: "POST", body: body))
    }

    func getRun(runID: String) async throws -> JSONValue {
        guard let path = AndyAPI.runPath(runID) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid run.", retryable: false)
        }
        return try await send(makeRequest(path: path))
    }

    func stopRun(runID: String) async throws -> JSONValue {
        guard let path = AndyAPI.stopRunPath(runID) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid run.", retryable: false)
        }
        return try await send(
            makeRequest(path: path, method: "POST", idempotencyKey: UUID().uuidString)
        )
    }

    func respondApproval(approvalID: String, choice: String, expectedRevision: String) async throws -> JSONValue {
        guard let path = AndyAPI.approvalResponsePath(approvalID) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid approval.", retryable: false)
        }
        return try await send(
            makeRequest(
                path: path,
                method: "POST",
                body: ["choice": .string(choice), "expectedRevision": .string(expectedRevision)],
                idempotencyKey: UUID().uuidString
            )
        )
    }

    func alerts(status: String = "active", limit: Int = 50) async throws -> JSONValue {
        try await send(
            makeRequest(path: "/app/v1/alerts", query: ["status": status, "limit": String(limit)])
        )
    }

    func dismissAlert(alertID: String) async throws -> JSONValue {
        guard !alertID.isEmpty, alertID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid alert.", retryable: false)
        }
        return try await send(
            makeRequest(
                path: "/app/v1/alerts/\(alertID)/dismiss",
                method: "POST",
                idempotencyKey: UUID().uuidString
            )
        )
    }

    func dismissAlerts(_ ids: [String]) async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/alerts/dismiss", method: "POST", body: ["ids": .array(ids.map { .string($0) })]))
    }

    func models() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/models"))
    }

    func board(_ path: String = "", method: String = "GET", body: [String: JSONValue]? = nil) async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/board" + (path.isEmpty ? "" : "/" + path), method: method, body: body, timeout: 20))
    }

    func widgets() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/widgets", timeout: 20))
    }

    func usage() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/usage", timeout: 20))
    }

    func orderWidgets(_ ids: [String]) async throws {
        _ = try await send(makeRequest(path: "/app/v1/widgets/order", method: "PUT", body: ["ids": .array(ids.map { .string($0) })]))
    }

    /// One change to one widget: its size, an update now, or its removal.
    func changeWidget(_ id: String, method: String, action: String = "", body: [String: JSONValue]? = nil) async throws {
        guard !id.isEmpty, id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid widget.", retryable: false)
        }
        _ = try await send(makeRequest(path: "/app/v1/widgets/\(id)\(action)", method: method, body: body))
    }

    /// Uploads one JPEG and returns its media ID.
    func uploadPhoto(_ data: Data) async throws -> String {
        var request = try makeRequest(path: "/app/v1/media", method: "POST", timeout: 120)
        request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let value = try await send(request)
        guard let id = nonempty(value["id"]) else {
            throw AndyAPIError(status: 502, code: "invalid_response", message: "That photo did not upload.", retryable: true)
        }
        return id
    }

    /// Spoken audio for one short piece of a reply.
    func speech(_ text: String, voice: String, speed: Double) async throws -> Data {
        let request = try makeRequest(
            path: "/app/v1/voice/speech",
            method: "POST",
            body: ["text": .string(text), "voice": .string(voice), "speed": .number(speed)],
            accept: "audio/mpeg",
            timeout: 25
        )
        let (data, response) = try await transport.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, !data.isEmpty else {
            throw AndyAPIError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, code: "speech_unavailable", message: "Andy's voice is unavailable.", retryable: true)
        }
        return data
    }

    func desktopLink(ttlSeconds: Int = 86400) async throws -> JSONValue {
        try await send(
            makeRequest(
                path: "/app/v1/desktop/link",
                method: "POST",
                body: ["ttlSeconds": .number(Double(ttlSeconds))]
            )
        )
    }

    func runEvents(runID: String, after: String? = nil) -> AsyncThrowingStream<AndyServerEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    guard let path = AndyAPI.runEventsPath(runID) else {
                        throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid run.", retryable: false)
                    }
                    // The server says something at least every 20 seconds.
                    var request = try makeRequest(path: path, accept: "text/event-stream", timeout: 60)
                    if let after { request.setValue(after, forHTTPHeaderField: "Last-Event-ID") }
                    let (bytes, response) = try await transport.bytes(for: request)
                    guard let http = response as? HTTPURLResponse else {
                        throw AndyAPIError(status: 0, code: "network", message: "Andy did not answer.", retryable: true)
                    }
                    guard (200..<300).contains(http.statusCode) else {
                        var data = Data()
                        for try await byte in bytes {
                            data.append(byte)
                            if data.count >= 8192 { break }
                        }
                        let value = (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
                        throw message(for: value, status: http.statusCode)
                    }
                    var parser = SSEParser()
                    for try await byte in bytes {
                        try Task.checkCancellation()
                        if let event = try parser.feed(byte) {
                            if let payload = try? JSONValue.parse(event.data), !payload.object.isEmpty {
                                continuation.yield(AndyServerEvent(name: event.name, data: payload, id: event.id))
                            }
                            if event.name == "done" {
                                continuation.finish()
                                return
                            }
                        }
                    }
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch let error as URLError where error.code == .cancelled {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

func nonempty(_ value: JSONValue) -> String? {
    let text = value.string
    return text.isEmpty ? nil : text
}

enum AndyWire {
    static func capabilities(_ value: JSONValue) -> AndyCapabilities {
        AndyCapabilities(
            speech: value["speech"].bool,
            fullAccess: value["fullAccess"].bool,
            attachments: value["attachments"].bool,
            steer: value["steer"].bool,
            dashboard: value["dashboard"].bool,
            playerMessages: value["playerMessages"].bool,
            mainChat: value["mainChat"].bool,
            watches: value["watches"].bool,
            search: value["search"].bool,
            board: value["board"].bool,
            // Other people's apps have the Workboard and no conversations.
            chat: value["chat"].bool || !value["board"].bool,
            commands: value["commands"].bool,
            models: value["models"].bool,
            desktop: value["desktop"].bool,
            goals: value["goals"].bool,
            fork: value["fork"].bool,
            threadOrder: value["threadOrder"].bool,
            desk: value["desk"].bool,
            push: value["push"].bool
        )
    }

    static func date(_ value: JSONValue) -> Date? {
        let text = value.string
        guard !text.isEmpty else { return nil }
        return fractional.date(from: text) ?? plain.date(from: text)
    }

    // Making one of these is slow, and every streamed event carries a time. Reading with one is safe from any thread.
    nonisolated(unsafe) private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    nonisolated(unsafe) private static let plain = ISO8601DateFormatter()

    static func desktopSession(_ value: JSONValue) -> AndyDesktopSession? {
        guard let raw = nonempty(value["url"]),
              raw.lowercased().hasPrefix("https://"),
              let url = URL(string: raw),
              url.host != nil else { return nil }
        return AndyDesktopSession(url: url, expiresAt: date(value["expiresAt"]))
    }

    static func goal(_ value: JSONValue) -> AndyGoal? {
        let threadID = value["threadId"].string
        let objective = value["objective"].string
        guard !threadID.isEmpty, !objective.isEmpty else { return nil }
        let subgoals: [AndySubgoal] = value["subgoals"].array.compactMap { item in
            let text = item["text"].string
            guard !text.isEmpty else { return nil }
            let id = nonempty(item["id"]) ?? text
            return AndySubgoal(id: id, text: text, done: item["done"].bool)
        }
        return AndyGoal(
            threadID: threadID,
            objective: objective,
            status: AndyGoalStatus(rawValue: value["status"].string) ?? .active,
            turnsUsed: Int(value["turnsUsed"].number ?? 0),
            maxTurns: Int(value["maxTurns"].number ?? 10),
            subgoals: subgoals,
            lastSummary: value["lastSummary"].string,
            updatedAt: date(value["updatedAt"]) ?? Date()
        )
    }

    static func command(_ value: JSONValue) -> AndySlashCommand? {
        let name = value["name"].string
        guard !name.isEmpty else { return nil }
        let choices = value["choices"].array.compactMap { nonempty($0) }
        return AndySlashCommand(
            name: name,
            category: nonempty(value["category"]) ?? "Session",
            icon: nonempty(value["icon"]) ?? "terminal",
            description: value["description"].string,
            usage: nonempty(value["usage"]) ?? "/\(name)",
            argHint: value["argHint"].string,
            instant: value["instant"].bool,
            worksWhileBusy: value["worksWhileBusy"].bool,
            choices: choices
        )
    }

    static func thread(_ value: JSONValue) -> AndyThread? {
        let id = value["id"].string
        guard !id.isEmpty else { return nil }
        return AndyThread(
            id: id,
            title: value["title"].string,
            preview: value["preview"].string,
            updatedAt: date(value["updatedAt"]) ?? Date(),
            archived: value["archived"].bool,
            pendingApprovalCount: Int(value["pendingApprovalCount"].number ?? 0),
            activeRunID: nonempty(value["activeRunId"]),
            parentThreadID: nonempty(value["parentThreadId"]),
            childThreadCount: Int(value["childThreadCount"].number ?? 0),
            model: nonempty(value["model"]),
            provider: nonempty(value["provider"]),
            reasoningEffort: nonempty(value["reasoningEffort"]),
            goal: value["goal"].object.isEmpty ? nil : Self.goal(value["goal"]),
            fullAccess: value["fullAccess"].bool,
            effort: AndyEffort(rawValue: value["effort"]["mode"].string),
            main: value["main"].bool,
            card: nonempty(value["card"]),
            job: nonempty(value["job"]),
            pinned: value["pinned"].number.map { Int($0) }
        )
    }

    static func route(_ value: JSONValue) -> AndyRoute? {
        guard let level = AndyEffort(rawValue: value["level"].string) else { return nil }
        return AndyRoute(level: level, model: nonempty(value["model"]), place: nonempty(value["place"]))
    }

    static func messageStatus(_ raw: String) -> AndyMessageStatus {
        switch raw {
        case "streaming": return .streaming
        case "cancelled": return .cancelled
        case "failed": return .failed
        default: return .final
        }
    }

    static func stepState(_ raw: String) -> AndyStepState {
        switch raw {
        case "running": return .running
        case "done": return .done
        case "failed": return .failed
        case "stopped": return .stopped
        default: return .pending
        }
    }

    static func step(_ value: JSONValue) -> AndyProgressStep? {
        let id = value["id"].string
        guard !id.isEmpty else { return nil }
        return AndyProgressStep(
            id: id,
            label: value["label"].string,
            state: stepState(value["state"].string),
            at: date(value["updatedAt"]) ?? Date(),
            said: value["kind"].string == "update" ? names(value) : nil
        )
    }

    static func message(_ value: JSONValue) -> AndyMessage? {
        let id = value["id"].string
        guard !id.isEmpty else { return nil }
        return AndyMessage(
            id: id,
            role: value["role"].string == "owner" ? .owner : .andy,
            text: value["text"].string,
            at: date(value["createdAt"]) ?? Date(),
            status: messageStatus(value["status"].string),
            runID: nonempty(value["runId"]),
            names: names(value)
        )
    }

    static func approval(_ value: JSONValue) -> AndyApproval? {
        let id = value["id"].string
        let runID = value["runId"].string
        let threadID = value["threadId"].string
        guard !id.isEmpty, !runID.isEmpty, !threadID.isEmpty else { return nil }
        let choices: [AndyApprovalChoice] = value["choices"].array.compactMap { item in
            let choiceID = item["id"].string
            guard !choiceID.isEmpty else { return nil }
            let style: AndyApprovalStyle
            switch item["style"].string {
            case "primary": style = .primary
            case "destructive": style = .destructive
            default: style = .neutral
            }
            return AndyApprovalChoice(
                id: choiceID,
                label: item["label"].string,
                style: style,
                requiresUnlock: item["requiresUnlock"].bool
            )
        }
        return AndyApproval(
            id: id,
            runID: runID,
            threadID: threadID,
            revision: Int(value["revision"].string) ?? 1,
            title: value["title"].string,
            summary: value["summary"].string,
            targetLabel: nonempty(value["target"]["label"]),
            choices: choices,
            status: AndyApprovalStatus(rawValue: value["status"].string) ?? .pending,
            createdAt: date(value["createdAt"]) ?? Date(),
            expiresAt: date(value["expiresAt"]),
            question: value["kind"].string == "question" || !choices.isEmpty && !choices.contains { $0.id == "approve" },
            answer: value["answer"].string
        )
    }

    static func run(_ value: JSONValue) -> AndyRun? {
        let id = value["id"].string
        let threadID = value["threadId"].string
        guard !id.isEmpty, !threadID.isEmpty else { return nil }
        return AndyRun(
            id: id,
            threadID: threadID,
            threadTitle: value["threadTitle"].string,
            status: AndyRunStatus(rawValue: value["status"].string) ?? .failed,
            title: value["title"].string,
            startedAt: date(value["startedAt"]) ?? Date(),
            updatedAt: date(value["updatedAt"]) ?? Date(),
            endedAt: date(value["endedAt"]),
            resultMessageID: nonempty(value["resultMessageId"]),
            errorMessage: nonempty(value["error"]["message"]),
            progress: value["progress"].array.compactMap { Self.step($0) },
            approval: value["approval"].object.isEmpty ? nil : Self.approval(value["approval"]),
            route: Self.route(value["route"]),
            note: nonempty(value["note"])
        )
    }

    static func httpsURL(_ value: JSONValue) -> URL? {
        let text = value.string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: text), url.scheme?.lowercased() == "https", url.host != nil else { return nil }
        return url
    }

    static func alert(_ value: JSONValue) -> AndyAlert? {
        let id = value["id"].string
        let title = value["title"].string
        guard !id.isEmpty, !title.isEmpty else { return nil }
        let created = date(value["createdAt"]) ?? Date()
        return AndyAlert(
            id: id,
            kind: value["kind"].string,
            severity: AndyAlertSeverity(wire: value["severity"].string),
            title: title,
            summary: value["summary"].string,
            targetLabel: nonempty(value["targetLabel"]),
            targetURL: httpsURL(value["targetUrl"]),
            actionLabel: nonempty(value["actionLabel"]),
            actionURL: httpsURL(value["actionUrl"]),
            prompt: nonempty(value["prompt"]),
            source: nonempty(value["source"]),
            createdAt: created,
            updatedAt: date(value["updatedAt"]) ?? created,
            dismissedAt: date(value["dismissedAt"])
        )
    }
}
