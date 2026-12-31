import AVFoundation
import Combine
import LakesideCore
import SwiftUI

/// Reads Andy's replies aloud in an ordinary chat. Nothing listens: the microphone stays off, and what is written stays on screen.
/// A spoken conversation is AndyVoice, and this keeps quiet while one is going on.
@MainActor
final class AndyReader: NSObject, ObservableObject {
    static let key = "andy-speak-replies"

    struct Piece: Equatable {
        let id: String
        let text: String
    }

    /// Every new reply is read as it is written.
    @Published var on: Bool {
        didSet {
            guard on != oldValue else { return }
            UserDefaults.standard.set(on, forKey: Self.key)
            if on { begin() } else { stop() }
        }
    }
    /// The message being read, or nil in silence.
    @Published private(set) var reading: String?

    private weak var store: AndyStore?
    private var watchers: Set<AnyCancellable> = []
    private var calling = false
    private var threadID: String?
    private var since = Date()
    private var asked = Date.distantPast
    private var known: Set<String> = []
    private var said: [String: Int] = [:]
    private var announced: String?

    private var waiting: [Piece] = []
    private var task: Task<Void, Never>?
    private var token = UUID()
    private var player: AVAudioPlayer?
    private let phone = AVSpeechSynthesizer()

    override init() {
        on = UserDefaults.standard.bool(forKey: Self.key)
        super.init()
    }

    func follow(_ store: AndyStore, voice: AndyVoice) {
        guard self.store == nil else { return }
        self.store = store
        begin()
        store.objectWillChange.receive(on: RunLoop.main).sink { [weak self] _ in self?.advance() }.store(in: &watchers)
        store.streamed.receive(on: RunLoop.main).sink { [weak self] _ in self?.advance() }.store(in: &watchers)
        // Told before the call opens the microphone, so the two never hold the sound at once.
        voice.$state.map { $0 != .off }.removeDuplicates().sink { [weak self] now in
            guard let self else { return }
            self.calling = now
            if now { self.stop() } else { self.begin() }
        }.store(in: &watchers)
        NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(rerouted(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
    }

    /// One reply on request, whether or not new ones are read. Asking again stops it.
    func toggle(_ message: AndyMessage) {
        if reading == message.id { return stop() }
        stop()
        guard !calling else { return }
        said[message.id] = Int.max
        say(message.id, VoiceSegments.sentences(AndyText.spoken(message.text, streaming: false)).map(\.text))
    }

    func stop() {
        token = UUID()
        task?.cancel()
        task = nil
        waiting = []
        player?.stop()
        player = nil
        phone.stopSpeaking(at: .immediate)
        forget()
        guard reading != nil else { return }
        reading = nil
        release()
    }

    // MARK: Which words are new

    /// Everything already there counts as read.
    private func begin() {
        threadID = store?.selectedThreadID
        since = Date()
        asked = lastQuestion ?? .distantPast
        announced = threadID.flatMap { store?.activeRun(in: $0)?.approval?.id }
        forget()
    }

    private func forget() {
        known.formUnion((threadID.flatMap { store?.messages[$0] } ?? []).map(\.id))
    }

    private var lastQuestion: Date? { threadID.flatMap { store?.messages[$0]?.last { $0.role == .owner }?.at } }

    /// History that is still loading arrives late and is not new. The clocks of the phone and the server may differ a little.
    nonisolated static func isNew(_ message: AndyMessage, since: Date) -> Bool {
        message.role == .andy && (message.status == .streaming || message.at > since.addingTimeInterval(-30))
    }

    private func advance() {
        guard on, !calling, let store else { return }
        if threadID != store.selectedThreadID {
            stop()
            begin()
        }
        guard let threadID else { return }
        // A new question ends the answer to the last one. The same question comes back from the server with its own time.
        if let last = lastQuestion, last > asked.addingTimeInterval(3) {
            if reading != nil { stop() }
            asked = last
        }
        for message in store.messages[threadID] ?? [] where !known.contains(message.id) && (said[message.id] != nil || Self.isNew(message, since: since)) {
            let done = message.status != .streaming
            var sentences = VoiceSegments.sentences(AndyText.spoken(message.text, streaming: !done)).map(\.text)
            // The last one may still be growing.
            if !done { sentences = Array(sentences.dropLast()) }
            let before = said[message.id] ?? 0
            said[message.id] = max(before, sentences.count)
            if sentences.count > before { say(message.id, Array(sentences[before...])) }
            if done { known.insert(message.id) }
        }
        if let approval = store.activeRun(in: threadID)?.approval, approval.status == .pending, announced != approval.id {
            announced = approval.id
            say(approval.id, [approval.smart.headline, "It is on your screen."])
        }
    }

    // MARK: Saying them

    /// Short sentences are joined, so the voice does not stop after each. The first stays alone for a quick start.
    nonisolated static func pieces(_ id: String, _ sentences: [String], starting: Bool) -> [Piece] {
        var found: [Piece] = []
        for sentence in sentences where sentence.contains(where: { $0.isLetter || $0.isNumber }) {
            if let last = found.last, found.count > (starting ? 1 : 0), last.text.count + sentence.count < 260 {
                found[found.count - 1] = Piece(id: id, text: last.text + " " + sentence)
            } else {
                found.append(Piece(id: id, text: sentence))
            }
        }
        return found
    }

    private func say(_ id: String, _ sentences: [String]) {
        waiting += Self.pieces(id, sentences, starting: task == nil)
        guard task == nil, !waiting.isEmpty else { return }
        let mine = UUID()
        token = mine
        task = Task { [weak self] in await self?.read(mine) }
    }

    private func read(_ mine: UUID) async {
        var ahead: (piece: Piece, sound: Task<Data?, Never>)?
        var quiet = 0
        while token == mine {
            let piece: Piece
            let sound: Data?
            if let next = ahead {
                ahead = nil
                piece = next.piece
                sound = await next.sound.value
            } else if !waiting.isEmpty {
                piece = waiting.removeFirst()
                reading = piece.id
                sound = await fetch(piece.text)
            } else if writing, quiet < 40 {
                quiet += 1
                try? await Task.sleep(for: .milliseconds(100))
                continue
            } else {
                break
            }
            guard token == mine else { return }
            quiet = 0
            // The next one is fetched while this one plays, so they join up.
            if !waiting.isEmpty {
                let next = waiting.removeFirst()
                ahead = (next, Task { [weak self] in await self?.fetch(next.text) })
            }
            if reading != piece.id { reading = piece.id }
            await play(sound, piece.text, mine)
        }
        guard token == mine else { return }
        task = nil
        reading = nil
        release()
    }

    private var writing: Bool { threadID.flatMap { store?.messages[$0]?.last }.map { $0.role == .andy && $0.status == .streaming } ?? false }

    /// Nil when the server's voice is not there. The phone reads it then.
    private func fetch(_ text: String) async -> Data? {
        let voice = AndyVoice.chosen(UserDefaults.standard.string(forKey: "andy-voice"))
        guard voice != "phone", let store, store.capabilities.speech else { return nil }
        return try? await store.speech(text, voice: voice, speed: speed)
    }

    private var speed: Double { UserDefaults.standard.object(forKey: "andy-voice-speed") as? Double ?? 1.0 }

    private func play(_ sound: Data?, _ text: String, _ mine: UUID) async {
        if store?.fixtureMode == true {
            try? await Task.sleep(for: .seconds(6))
            return
        }
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? audio.setActive(true)
        if let sound, let next = try? AVAudioPlayer(data: sound), next.play() {
            player = next
            while token == mine, next.isPlaying { try? await Task.sleep(for: .milliseconds(40)) }
            return
        }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.hasPrefix(Locale.current.language.languageCode?.identifier ?? "en") }
            .max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: "en-US")
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * Float(min(1.3, max(0.8, speed)))
        phone.speak(utterance)
        while token == mine, phone.isSpeaking { try? await Task.sleep(for: .milliseconds(40)) }
    }

    /// Music comes back up. A call that is starting keeps the sound for itself.
    private func release() {
        guard !calling, store?.fixtureMode != true else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    @objc nonisolated private func interrupted(_ note: Notification) {
        guard note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
        Task { @MainActor [weak self] in self?.stop() }
    }

    /// Headphones that come out must not leave him talking to the room.
    @objc nonisolated private func rerouted(_ note: Notification) {
        guard note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
        Task { @MainActor [weak self] in self?.stop() }
    }
}

/// Under a reply: reads this one, or stops it.
private struct AndyVoiceReaderKey: EnvironmentKey { static let defaultValue: AndyReader? = nil }

extension EnvironmentValues {
    /// Held for its actions only. Watching it would redraw every message while he reads.
    var andyVoiceReader: AndyReader? {
        get { self[AndyVoiceReaderKey.self] }
        set { self[AndyVoiceReaderKey.self] = newValue }
    }
}

struct AndyReadButton: View {
    @EnvironmentObject private var reader: AndyReader
    let message: AndyMessage

    var body: some View {
        let on = reader.reading == message.id
        Button {
            AndyHaptics.light()
            reader.toggle(message)
        } label: {
            Image(systemName: on ? "stop.fill" : "speaker.wave.2").font(.system(size: 13)).foregroundStyle(on ? AndyTheme.accent : AndyTheme.muted)
                .frame(width: 38, height: 34).contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(on ? "Stop" : "Read aloud")
        .accessibilityIdentifier("andy-read-msg")
    }
}

/// Beside the message box for as long as he reads, wherever the chat is scrolled to.
struct AndyReadStop: View {
    @EnvironmentObject private var reader: AndyReader

    var body: some View {
        if reader.reading != nil {
            Button {
                AndyHaptics.light()
                reader.stop()
            } label: {
                Image(systemName: "speaker.slash").font(.system(size: 15, weight: .medium)).frame(width: 40, height: 40).andyGlass(radius: 20, interactive: true)
            }
            .buttonStyle(AndyPress(depth: 0.93, glass: true))
            .accessibilityLabel("Stop reading")
            .accessibilityIdentifier("andy-read-stop")
            .padding(.trailing, 16)
            .modifier(AndyAboveBox())
            .transition(.andyPop)
        }
    }
}
