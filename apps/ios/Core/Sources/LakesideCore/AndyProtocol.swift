import Foundation

/// Routes and values shared by the Andy app and its backend contract.
public enum AndyAPI {
    public static let version = 1

    /// IDs are opaque to people. They stay path-safe so a client can never
    /// turn a server value into another route.
    public static func validID(_ value: String) -> Bool {
        guard !value.isEmpty, value.count <= 120 else { return false }
        return value.allSatisfy { character in
            character.isASCII && (character.isLetter || character.isNumber || character == "_" || character == "-")
        }
    }

    public static func threadPath(_ threadID: String) -> String? {
        guard validID(threadID) else { return nil }
        return "/app/v1/threads/\(threadID)"
    }

    public static func messagesPath(_ threadID: String) -> String? {
        threadPath(threadID).map { $0 + "/messages" }
    }

    public static func runPath(_ runID: String) -> String? {
        guard validID(runID) else { return nil }
        return "/app/v1/runs/\(runID)"
    }

    public static func runEventsPath(_ runID: String) -> String? {
        runPath(runID).map { $0 + "/events" }
    }

    public static func stopRunPath(_ runID: String) -> String? {
        runPath(runID).map { $0 + "/stop" }
    }

    public static func approvalResponsePath(_ approvalID: String) -> String? {
        guard validID(approvalID) else { return nil }
        return "/app/v1/approvals/\(approvalID)/respond"
    }
}

public struct AndyEvent: Equatable, Sendable {
    public let name: String
    public let payload: JSONValue

    public init(name: String, payload: JSONValue) {
        self.name = name
        self.payload = payload
    }
}

public enum AndyEventDecoder {
    /// Decode one run-stream frame. Frames must be JSON objects. Unknown event
    /// names are preserved so an older client can ignore what it does not use.
    public static func decode(name: String, data: String) -> AndyEvent? {
        guard let payload = try? JSONValue.parse(data), !payload.object.isEmpty else { return nil }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return AndyEvent(name: trimmed.isEmpty ? "message" : trimmed, payload: payload)
    }
}
