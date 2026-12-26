import Foundation
import Security
import LakesideCore

struct AndyServerEvent: Equatable {
    let name: String
    let data: JSONValue
}

struct AndyAPIError: LocalizedError, Equatable {
    let status: Int
    let code: String
    let message: String
    let retryable: Bool

    var errorDescription: String? { message }
}

struct AndySavedSession: Codable, Equatable {
    let server: String
    let token: String
}

enum AndyCredentialStore {
    private static let service = "net.lakesidegames.andy.session"
    private static let account = "owner-device"

    private static func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    static func save(server: String, token: String) {
        guard let data = try? JSONEncoder().encode(AndySavedSession(server: server, token: token)) else { return }
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(baseQuery() as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var add = baseQuery()
            for (key, value) in attributes { add[key] = value }
            _ = SecItemAdd(add as CFDictionary, nil)
        }
    }

    static func load() -> AndySavedSession? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(AndySavedSession.self, from: data)
    }

    static func clear() {
        SecItemDelete(baseQuery() as CFDictionary)
    }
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
    private let transport: URLSession

    init(baseURL: URL, token: String?) {
        self.baseURL = baseURL
        self.token = token
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 90
        configuration.timeoutIntervalForResource = 900
        let delegate = AndyNoRedirects()
        self.redirectDelegate = delegate
        self.transport = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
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
        request.setValue("Andy/0.1.0 (iOS)", forHTTPHeaderField: "User-Agent")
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

    private func send(_ request: URLRequest) async throws -> JSONValue {
        do {
            let (data, response) = try await transport.data(for: request)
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

    func me() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/me"))
    }

    func rotateToken() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/auth/rotate", method: "POST", idempotencyKey: UUID().uuidString))
    }

    func revoke() async throws -> JSONValue {
        try await send(makeRequest(path: "/app/v1/auth/revoke", method: "POST", idempotencyKey: UUID().uuidString))
    }

    func threads(cursor: String? = nil, limit: Int = 30) async throws -> JSONValue {
        var query = ["archived": "false", "limit": String(limit)]
        if let cursor, !cursor.isEmpty { query["cursor"] = cursor }
        return try await send(makeRequest(path: "/app/v1/threads", query: query))
    }

    func createThread(title: String, parentThreadID: String? = nil) async throws -> JSONValue {
        var body: [String: JSONValue] = ["title": .string(title)]
        if let parentThreadID, !parentThreadID.isEmpty {
            body["parentThreadId"] = .string(parentThreadID)
        }
        return try await send(
            makeRequest(
                path: "/app/v1/threads",
                method: "POST",
                body: body,
                idempotencyKey: UUID().uuidString
            )
        )
    }

    func patchThread(threadID: String, title: String? = nil, archived: Bool? = nil) async throws -> JSONValue {
        guard !threadID.isEmpty, threadID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        var body: [String: JSONValue] = [:]
        if let title { body["title"] = .string(title) }
        if let archived { body["archived"] = .bool(archived) }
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

    func steerRun(runID: String, text: String) async throws -> JSONValue {
        guard !runID.isEmpty, runID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid run.", retryable: false)
        }
        return try await send(
            makeRequest(
                path: "/app/v1/runs/\(runID)/steer",
                method: "POST",
                body: ["text": .string(text)],
                idempotencyKey: UUID().uuidString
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

    func sendMessage(threadID: String, text: String) async throws -> JSONValue {
        guard let path = AndyAPI.messagesPath(threadID) else {
            throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid conversation.", retryable: false)
        }
        return try await send(
            makeRequest(
                path: path,
                method: "POST",
                body: ["text": .string(text)],
                idempotencyKey: UUID().uuidString
            )
        )
    }

    func runs(status: String = "recent", limit: Int = 50) async throws -> JSONValue {
        try await send(
            makeRequest(path: "/app/v1/runs", query: ["status": status, "limit": String(limit)])
        )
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

    func desktopLink(ttlSeconds: Int = 86400) async throws -> JSONValue {
        try await send(
            makeRequest(
                path: "/app/v1/desktop/link",
                method: "POST",
                body: ["ttlSeconds": .number(Double(ttlSeconds))]
            )
        )
    }

    func runEvents(runID: String) -> AsyncThrowingStream<AndyServerEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    guard let path = AndyAPI.runEventsPath(runID) else {
                        throw AndyAPIError(status: 400, code: "invalid_request", message: "Invalid run.", retryable: false)
                    }
                    let request = try makeRequest(path: path, accept: "text/event-stream", timeout: 900)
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
                                continuation.yield(AndyServerEvent(name: event.name, data: payload))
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
    static func date(_ value: JSONValue) -> Date? {
        let text = value.string
        guard !text.isEmpty else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: text) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: text)
    }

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
            goal: value["goal"].object.isEmpty ? nil : Self.goal(value["goal"])
        )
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
            at: date(value["updatedAt"]) ?? Date()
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
            runID: nonempty(value["runId"])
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
            expiresAt: date(value["expiresAt"])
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
            statusSummary: value["statusSummary"].string,
            phaseLabel: value["phaseLabel"].string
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
