import XCTest
import LakesideCore
@testable import Andy

/// Answers the app's requests in place of a server.
final class AndyStand: URLProtocol {
    struct Asked {
        let method: String
        let path: String
        let key: String?
    }

    enum Reply {
        case answer(Int, String)
        /// The connection breaks. The request can have arrived all the same.
        case dropped
    }

    private static let lock = NSLock()
    private static var log: [Asked] = []
    private static var reply: (Asked) -> Reply = { _ in .dropped }

    static var asked: [Asked] { lock.withLock { log } }
    static func posts(_ path: String) -> [Asked] { asked.filter { $0.method == "POST" && $0.path == path } }

    static func use(_ reply: @escaping (Asked) -> Reply) {
        lock.withLock {
            log = []
            self.reply = reply
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        let asked = Asked(method: request.httpMethod ?? "GET", path: url.path, key: request.value(forHTTPHeaderField: "Idempotency-Key"))
        let answer = Self.lock.withLock { () -> Reply in
            Self.log.append(asked)
            return Self.reply(asked)
        }
        switch answer {
        case .dropped:
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
        case .answer(let status, let body):
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}

final class AndyOutboxTests: XCTestCase {
    private func item(_ id: String, in thread: String, steers: String? = nil) -> AndyOutgoing {
        AndyOutgoing(id: id, threadID: thread, text: "Words " + id, at: Date(timeIntervalSince1970: 1_800_000_000), steers: steers)
    }

    private func file() -> AndyOutboxFile {
        AndyOutboxFile(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("outbox.json"))
    }

    func testWordsInOneConversationNeverOvertakeEachOther() {
        var outbox = AndyOutbox()
        outbox.add(item("1", in: "a"))
        outbox.add(item("2", in: "a"))
        outbox.add(item("3", in: "b"))
        outbox.add(item("1", in: "a"))
        XCTAssertEqual(outbox.items.map(\.id), ["1", "2", "3"])
        XCTAssertEqual(outbox.next()?.id, "1")
        XCTAssertEqual(outbox.next(skipping: ["1"])?.id, "3")
        XCTAssertEqual(outbox.next(busy: { $0 == "a" })?.id, "3")
        XCTAssertNil(outbox.next(skipping: ["1", "3"]))
        outbox.remove("1")
        XCTAssertEqual(outbox.next()?.id, "2")
    }

    func testGuidanceGoesOutWhileTheWorkIsStillRunning() {
        var outbox = AndyOutbox()
        outbox.add(item("1", in: "a", steers: "run_1"))
        XCTAssertEqual(outbox.next(busy: { _ in true })?.id, "1")
        outbox.stopSteering("1")
        XCTAssertNil(outbox.next(busy: { _ in true }))
    }

    func testTheOutboxSurvivesARestartAndLeavesNoEmptyFile() throws {
        let file = file()
        var outbox = AndyOutbox()
        var first = item("1", in: "thr_pending_1")
        first.newChat = AndyOutgoing.NewChat(key: "chat-key", title: "Harbor", model: nil, effort: "high")
        outbox.add(first)
        file.save(outbox)
        XCTAssertEqual(file.load(), outbox)
        file.save(AndyOutbox())
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.url.path))
        XCTAssertTrue(file.load().isEmpty)
    }

    func testEverythingWrittenInANewChatMovesToItsRealName() {
        var outbox = AndyOutbox()
        var first = item("1", in: "thr_pending_1")
        first.newChat = AndyOutgoing.NewChat(key: "chat-key", title: "Harbor")
        outbox.add(first)
        outbox.add(item("2", in: "thr_pending_1"))
        outbox.move(from: "thr_pending_1", to: "thr_real")
        XCTAssertEqual(outbox.items.map(\.threadID), ["thr_real", "thr_real"])
        XCTAssertNil(outbox.items[0].newChat)
        let shown = outbox.shown(in: "thr_real", over: [item("1", in: "thr_real").message(waiting: true)])
        XCTAssertEqual(shown.map(\.id), ["msg_pending_1", "msg_pending_2"])
        XCTAssertTrue(shown.allSatisfy(\.waiting))
    }

    @MainActor
    func testOnlyTroubleOnTheWayIsWorthWaitingFor() {
        func api(_ status: Int, _ code: String) -> AndyAPIError { AndyAPIError(status: status, code: code, message: "", retryable: false) }
        XCTAssertTrue(AndyStore.canWait(URLError(.notConnectedToInternet)))
        XCTAssertTrue(AndyStore.canWait(api(409, "thread_busy")))
        XCTAssertTrue(AndyStore.canWait(api(503, "unavailable")))
        XCTAssertFalse(AndyStore.canWait(api(400, "invalid_request")))
        XCTAssertFalse(AndyStore.canWait(api(401, "unauthorized")))
    }
}

@MainActor
final class AndyOfflineTests: XCTestCase {
    private let stamp = "2030-01-01T10:00:00Z"
    private var folder = URL(fileURLWithPath: NSTemporaryDirectory())

    private func thread(_ id: String, _ title: String) -> String {
        "{\"id\":\"\(id)\",\"title\":\"\(title)\",\"preview\":\"\",\"status\":\"idle\",\"createdAt\":\"\(stamp)\",\"updatedAt\":\"\(stamp)\"}"
    }

    private func sent(_ thread: String) -> String {
        "{\"message\":{\"id\":\"msg_1\",\"threadId\":\"\(thread)\",\"role\":\"owner\",\"text\":\"Check the harbor\",\"status\":\"final\",\"runId\":\"run_1\",\"createdAt\":\"\(stamp)\"},"
            + "\"run\":{\"id\":\"run_1\",\"threadId\":\"\(thread)\",\"title\":\"Check the harbor\",\"status\":\"done\",\"startedAt\":\"\(stamp)\",\"updatedAt\":\"\(stamp)\",\"progress\":[]}}"
    }

    override func setUp() async throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        AndyAPIClient.stand = AndyStand.self
    }

    override func tearDown() async throws {
        AndyStand.use { _ in .dropped }
        AndyAPIClient.stand = nil
        try? FileManager.default.removeItem(at: folder)
    }

    private func store() -> AndyStore {
        AndyStore(
            client: AndyAPIClient(baseURL: URL(string: "https://andy.example")!, token: "test"),
            outboxFile: AndyOutboxFile(url: folder.appendingPathComponent("outbox.json"))
        )
    }

    private func eventually(_ what: String, _ check: () -> Bool) async {
        for _ in 0..<500 {
            if check() { return }
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("Never happened: " + what)
    }

    func testAMessageWhoseAnswerWasLostIsSentAgainUnderTheSameKeyAndShowsOnce() async {
        var back = false
        AndyStand.use { asked in
            if asked.method == "POST", asked.path == "/app/v1/threads" { return .answer(201, self.thread("thr_1", "Check the harbor")) }
            if asked.method == "POST", asked.path == "/app/v1/threads/thr_1/messages" {
                return back ? .answer(202, self.sent("thr_1")) : .dropped
            }
            return .answer(503, "{\"error\":{\"code\":\"unavailable\",\"message\":\"Later\"}}")
        }
        let store = store()
        await store.send("Check the harbor")
        await eventually("waiting") { store.currentMessages.contains { $0.waiting } }
        XCTAssertEqual(store.outbox.items.count, 1)
        AndyOutboxFile.settle()
        XCTAssertEqual(AndyOutboxFile(url: folder.appendingPathComponent("outbox.json")).load(), store.outbox)

        back = true
        store.sendWaiting()
        await eventually("sent") { store.outbox.isEmpty }
        let keys = AndyStand.posts("/app/v1/threads/thr_1/messages").map(\.key)
        XCTAssertGreaterThanOrEqual(keys.count, 2)
        XCTAssertNotNil(keys[0])
        XCTAssertEqual(Set(keys).count, 1)
        XCTAssertEqual(store.messages["thr_1"]?.filter { $0.role == .owner }.map(\.id), ["msg_1"])
        XCTAssertEqual(AndyStand.posts("/app/v1/threads").count, 1)
    }

    func testTheChoiceIsStillBeingMadeAfterTheServerNamesTheRun() async throws {
        AndyStand.use { asked in
            if asked.method == "POST", asked.path == "/app/v1/threads" { return .answer(201, self.thread("thr_1", "Check the harbor")) }
            if asked.method == "POST", asked.path == "/app/v1/threads/thr_1/messages" {
                return .answer(202, self.sent("thr_1").replacingOccurrences(of: "\"status\":\"done\"", with: "\"status\":\"running\""))
            }
            return .answer(503, "{\"error\":{\"code\":\"unavailable\",\"message\":\"Later\"}}")
        }
        let store = store()
        await store.send("Check the harbor")
        await eventually("accepted") { store.runs.contains { $0.id == "run_1" } }
        let run = try XCTUnwrap(store.runs.first { $0.id == "run_1" })
        XCTAssertTrue(store.isDeciding(run))

        store.receive("run.started", [:], runID: "run_1", threadID: "thr_1")
        XCTAssertFalse(store.isDeciding(try XCTUnwrap(store.runs.first { $0.id == "run_1" })))
        store.stepAway()
    }

    func testAChatStartedWithoutAConnectionOutlivesTheAppAndGoesOutOnce() async {
        AndyStand.use { _ in .dropped }
        let first = store()
        await first.send("Check the harbor")
        await eventually("waiting") { first.currentMessages.contains { $0.waiting } }
        let key = AndyStand.posts("/app/v1/threads").first?.key
        AndyOutboxFile.settle()

        AndyStand.use { asked in
            if asked.method == "POST", asked.path == "/app/v1/threads" { return .answer(201, self.thread("thr_1", "Check the harbor")) }
            if asked.method == "POST", asked.path == "/app/v1/threads/thr_1/messages" { return .answer(202, self.sent("thr_1")) }
            return .answer(503, "{\"error\":{\"code\":\"unavailable\",\"message\":\"Later\"}}")
        }
        let second = store()
        XCTAssertEqual(second.threads.map(\.title), ["Check the harbor"])
        second.sendWaiting()
        await eventually("sent") { second.outbox.isEmpty }
        XCTAssertNotNil(key)
        XCTAssertEqual(AndyStand.posts("/app/v1/threads").first?.key, key)
        XCTAssertEqual(AndyStand.posts("/app/v1/threads/thr_1/messages").count, 1)
        XCTAssertEqual(second.threads.map(\.id), ["thr_1"])
        AndyOutboxFile.settle()
        XCTAssertTrue(AndyOutboxFile(url: folder.appendingPathComponent("outbox.json")).load().isEmpty)
    }

    func testAWaitingMessageCanBeTakenBack() async throws {
        AndyStand.use { _ in .dropped }
        let store = store()
        await store.send("Check the harbor")
        await eventually("waiting") { store.currentMessages.contains { $0.waiting } }
        let waiting = try XCTUnwrap(store.currentMessages.first { $0.waiting })
        store.takeBack(waiting.id)
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertNil(store.selectedThreadID)
        XCTAssertEqual(store.drafts[nil], "Check the harbor")
    }

    func testARefusedMessageComesBackToTheBox() async {
        AndyStand.use { asked in
            if asked.method == "POST", asked.path == "/app/v1/threads" { return .answer(201, self.thread("thr_1", "Check the harbor")) }
            return .answer(400, "{\"error\":{\"code\":\"invalid_request\",\"message\":\"Too long\"}}")
        }
        let store = store()
        await store.send("Check the harbor")
        await eventually("given back") { store.outbox.isEmpty }
        XCTAssertEqual(store.drafts["thr_1"], "Check the harbor")
        XCTAssertFalse(store.currentMessages.contains { $0.waiting })
    }

    func testSigningOutLeavesNothingWaiting() async {
        AndyStand.use { _ in .dropped }
        let store = store()
        await store.send("Check the harbor")
        await eventually("waiting") { !store.outbox.isEmpty }
        await store.disconnect()
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.appendingPathComponent("outbox.json").path))
    }
}

final class AndyCacheTests: XCTestCase {
    override func setUp() { AndyCache.clear() }
    override func tearDown() { AndyCache.clear() }

    func testACopyComesBackAndIsGoneAfterClearing() {
        AndyCache.save("m-thr_1", .object(["items": .array([.string("Hello")])]))
        AndyCache.settle()
        XCTAssertEqual(AndyCache.load("m-thr_1")?["items"].array.first?.string, "Hello")
        XCTAssertNotNil(AndyCache.savedAt("m-thr_1"))
        AndyCache.clear()
        XCTAssertNil(AndyCache.load("m-thr_1"))
    }

    func testANameCannotLeaveTheFolder() {
        AndyCache.save("../outside", .string("no"))
        AndyCache.settle()
        XCTAssertNil(AndyCache.load("../outside"))
    }

    func testOnlyTheNewestConversationsKeepACopy() {
        for name in ["m-a", "m-b", "m-c", "threads"] {
            AndyCache.save(name, .string(name))
            AndyCache.settle()
            Thread.sleep(forTimeInterval: 0.05)
        }
        AndyCache.prune(keep: 2)
        AndyCache.settle()
        XCTAssertNil(AndyCache.load("m-a"))
        XCTAssertNotNil(AndyCache.load("m-b"))
        XCTAssertNotNil(AndyCache.load("m-c"))
        XCTAssertNotNil(AndyCache.load("threads"))
    }
}
