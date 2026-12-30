import AVFoundation
import Combine
import LakesideCore
import Speech
import SwiftUI
import UIKit

/// A spoken conversation with Andy. One tap starts it, then nobody presses
/// anything: it hears a pause and sends, reads the answer aloud while it is
/// still being written, and stops the moment the owner talks over it.
///
/// One audio engine records and plays, with the system's voice processing on,
/// so the microphone does not hear Andy. Speech is recognised on the phone.
@MainActor
final class AndyVoice: NSObject, ObservableObject {
    enum State: Equatable { case off, starting, listening, thinking, speaking }

    @Published private(set) var state: State = .off
    /// What the owner is saying right now.
    @Published private(set) var heard = ""
    /// The sentence Andy is saying right now.
    @Published private(set) var caption = ""
    @Published private(set) var problem: String?
    @Published private(set) var needsSettings = false
    @Published private(set) var muted = false
    /// Docked keeps the conversation in view and shrinks voice to one bar.
    @Published var docked = false

    /// Loudness, read by the orb on every frame. Not published on purpose.
    private(set) var level: Double = 0

    var active: Bool { state != .off }

    private weak var store: AndyStore?
    private var watchers: Set<AnyCancellable> = []
    private var session = UUID()

    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let playFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
    private var wired = false
    private var tapped = false

    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var recognitionID = UUID()
    private var restarts = 0
    private var lastChange = Date()
    /// What the microphone caught of Andy himself, to leave out of the reply.
    private var echo = ""
    private var turnTask: Task<Void, Never>?

    private let backup = AVSpeechSynthesizer()
    private var speechTask: Task<Void, Never>?
    private var waiting: [String] = []
    private var playing: [String] = []
    private var playbackID = UUID()

    private var threadID: String?
    private var known: Set<String> = []
    private var spokenCount: [String: Int] = [:]
    private var announcedApproval: String?
    private var announcedFailure: String?
    /// When Andy last made a sound, and which steps he has already said.
    private var quietSince = Date()
    private var narrated: [String] = []
    private var began = Date()

    // MARK: Start and end

    func start(with store: AndyStore) async {
        guard state == .off else {
            docked = false
            return
        }
        self.store = store
        problem = nil
        needsSettings = false
        muted = false
        docked = false
        heard = ""
        caption = ""
        state = .starting
        let token = UUID()
        session = token
        follow(store)
        if store.fixtureMode {
            state = .listening
            return
        }
        guard await allowed(), session == token else {
            if session == token {
                stopAudio()
                problem = "Turn on Microphone and Speech Recognition for Andy to talk."
                needsSettings = true
                state = .off
            }
            return
        }
        do {
            try startAudio()
            try listen()
            state = .listening
            UIApplication.shared.isIdleTimerDisabled = true
            AndyHaptics.light()
            watchTurns()
        } catch {
            fail("The microphone could not start. Close other calls and try again.")
        }
    }

    func end() {
        session = UUID()
        watchers = []
        turnTask?.cancel()
        turnTask = nil
        silence()
        stopAudio()
        UIApplication.shared.isIdleTimerDisabled = false
        level = 0
        heard = ""
        caption = ""
        state = .off
    }

    func dismissProblem() {
        problem = nil
        needsSettings = false
    }

    private func fail(_ message: String) {
        end()
        problem = message
    }

    func toggleMute() {
        muted.toggle()
        AndyHaptics.light()
        if store?.fixtureMode == true { return }
        if muted {
            stopRecognition()
            heard = ""
        } else {
            try? listen()
        }
    }

    /// Tapping the orb cuts Andy off, or sends what has been said so far.
    func tap() {
        if state == .speaking {
            interrupt()
        } else if !heard.isEmpty {
            submit()
        }
    }

    private func allowed() async -> Bool {
        let speech = await withCheckedContinuation { (next: CheckedContinuation<Bool, Never>) in
            SFSpeechRecognizer.requestAuthorization { @Sendable status in next.resume(returning: status == .authorized) }
        }
        guard speech else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }

    // MARK: Audio

    private func startAudio() throws {
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
        try audio.setActive(true)
        if !wired {
            // Voice processing must be on before anything is connected.
            try? engine.inputNode.setVoiceProcessingEnabled(true)
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: playFormat)
            wired = true
            player.installTap(onBus: 0, bufferSize: 1024, format: nil) { @Sendable [weak self] buffer, _ in
                let loudness = AndyVoice.loudness(buffer, gain: 6)
                Task { @MainActor [weak self] in
                    guard let self, self.state == .speaking else { return }
                    self.level = max(loudness, self.level * 0.8)
                }
            }
            NotificationCenter.default.addObserver(self, selector: #selector(engineChanged), name: .AVAudioEngineConfigurationChange, object: engine)
            NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        }
        try installTap()
        engine.prepare()
        try engine.start()
        player.play()
    }

    private func installTap() throws {
        let input = engine.inputNode
        if tapped { input.removeTap(onBus: 0) }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0,
              let mono = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: 1) else {
            throw AndyVoiceError.noMicrophone
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { @Sendable [weak self] buffer, _ in
            // Voice processing can add channels. The first one is the voice.
            guard let source = buffer.floatChannelData?[0], buffer.frameLength > 0,
                  let copy = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength),
                  let target = copy.floatChannelData?[0] else { return }
            copy.frameLength = buffer.frameLength
            target.update(from: source, count: Int(buffer.frameLength))
            let loudness = AndyVoice.loudness(buffer, gain: 11)
            Task { @MainActor [weak self] in self?.hear(copy, loudness: loudness) }
        }
        tapped = true
    }

    nonisolated private static func loudness(_ buffer: AVAudioPCMBuffer, gain: Double) -> Double {
        guard let source = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for index in 0..<Int(buffer.frameLength) { sum += source[index] * source[index] }
        return min(1, Double((sum / Float(buffer.frameLength)).squareRoot()) * gain)
    }

    private func hear(_ buffer: AVAudioPCMBuffer, loudness: Double) {
        guard active, !muted else { return }
        request?.append(buffer)
        if state != .speaking { level = max(loudness, level * 0.82) }
    }

    private func stopAudio() {
        stopRecognition()
        player.stop()
        engine.stop()
        if tapped {
            engine.inputNode.removeTap(onBus: 0)
            tapped = false
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Headphones came or went. The formats may differ now, so start again.
    @objc nonisolated private func engineChanged() {
        Task { @MainActor [weak self] in self?.revive() }
    }

    @objc nonisolated private func interrupted(_ note: Notification) {
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        guard raw == AVAudioSession.InterruptionType.ended.rawValue else { return }
        Task { @MainActor [weak self] in self?.revive() }
    }

    private func revive() {
        guard active, state != .starting, store?.fixtureMode != true else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            try installTap()
            if !engine.isRunning { try engine.start() }
            player.play()
            if !muted { try listen() }
        } catch {
            fail("The microphone went away. Tap to start again.")
        }
    }

    // MARK: Listening

    private func listen() throws {
        stopRecognition()
        if recognizer == nil { recognizer = SFSpeechRecognizer(locale: .current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) }
        guard let recognizer, recognizer.isAvailable else { throw AndyVoiceError.noRecognizer }
        let next = SFSpeechAudioBufferRecognitionRequest()
        next.shouldReportPartialResults = true
        next.addsPunctuation = true
        next.taskHint = .dictation
        next.contextualStrings = ["Andy", "Lakeside", "A House Divided", "AHD", "Sentry", "pull request", "promote", "worker", "turn"]
        if recognizer.supportsOnDeviceRecognition { next.requiresOnDeviceRecognition = true }
        request = next
        heard = ""
        echo = ""
        lastChange = Date()
        let token = UUID()
        recognitionID = token
        recognition = recognizer.recognitionTask(with: next) { @Sendable [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let failed = error != nil
            Task { @MainActor [weak self] in self?.recognized(text, final: final, failed: failed, token: token) }
        }
    }

    private func stopRecognition() {
        recognitionID = UUID()
        recognition?.cancel()
        recognition = nil
        request?.endAudio()
        request = nil
    }

    private func recognized(_ text: String?, final: Bool, failed: Bool, token: UUID) {
        guard recognitionID == token, active, !muted else { return }
        let text = text.map { AndyVoiceRules.removing(echo, from: $0) }
        if let text, !text.isEmpty, text != heard {
            restarts = 0
            if state == .speaking {
                guard AndyVoiceRules.interrupts(text, saying: playing.joined(separator: " ")) else {
                    if !final && !failed {
                        echo = echo.isEmpty ? text : echo + " " + text
                        return
                    }
                    try? listen()
                    return
                }
                interrupt()
            }
            heard = text
            lastChange = Date()
        }
        guard final || failed else { return }
        if !heard.isEmpty, state != .speaking {
            submit()
            return
        }
        // Silence ends a recognition now and then. Start another quietly, and
        // slow down if it keeps failing.
        restarts += 1
        if restarts > 12 {
            fail("Speech recognition stopped. Tap to start again.")
            return
        }
        let delay = min(2000, 150 * restarts)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(delay))
            guard let self, self.recognitionID == token, self.active, !self.muted else { return }
            try? self.listen()
        }
    }

    private func watchTurns() {
        turnTask?.cancel()
        turnTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(120))
                guard let self, self.active else { return }
                if self.state == .speaking {
                    if !self.player.isPlaying { self.level *= 0.8 }
                } else {
                    self.level *= 0.9
                }
                self.narrate()
                guard !self.heard.isEmpty, self.state == .listening || self.state == .thinking else { continue }
                if Date().timeIntervalSince(self.lastChange) > AndyVoiceRules.pause(after: self.heard) { self.submit() }
            }
        }
    }

    /// Says what he is doing when he has worked in silence for a while. His own words always come first.
    private func narrate() {
        guard state == .thinking, heard.isEmpty, waiting.isEmpty, playing.isEmpty, let threadID, let run = store?.activeRun(in: threadID) else {
            quietSince = Date()
            return
        }
        guard run.status == .running,
              let words = AndyVoiceRules.narration(steps: run.progress.map(\.label), said: narrated, silence: Date().timeIntervalSince(quietSince)) else { return }
        narrated.append(words)
        quietSince = Date()
        say([words])
    }

    private func submit() {
        let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        heard = ""
        try? listen()
        guard let store, !text.isEmpty else { return }
        if AndyVoiceRules.isStop(text) {
            silence()
            state = .listening
            return
        }
        AndyHaptics.light()
        caption = ""
        let current = store.selectedThreadID
        if let current, store.activeRun(in: current) != nil {
            // Noise while Andy works should not steer him; a phrase should.
            guard text.split(separator: " ").count >= 2 else { return }
            state = .thinking
            Task { await store.steer(text, threadID: current) }
            return
        }
        begin(threadID: current)
        state = .thinking
        let token = session
        Task { [weak self] in
            await store.send(text, voice: true)
            guard let self, self.session == token else { return }
            if self.threadID == nil { self.threadID = store.selectedThreadID }
            self.advance()
        }
    }

    // MARK: Following the conversation

    /// Everything already on screen counts as said.
    private func begin(threadID: String?) {
        self.threadID = threadID
        spokenCount = [:]
        announcedApproval = nil
        narrated = []
        quietSince = Date()
        began = Date()
        known = Set((threadID.flatMap { store?.messages[$0] } ?? []).map(\.id))
    }

    private func follow(_ store: AndyStore) {
        begin(threadID: store.selectedThreadID)
        watchers = []
        store.objectWillChange
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.advance() }
            .store(in: &watchers)
        store.streamed
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.advance() }
            .store(in: &watchers)
    }

    private func advance() {
        guard active, let store else { return }
        if threadID != store.selectedThreadID {
            if state == .thinking, threadID == nil {
                threadID = store.selectedThreadID
            } else {
                // The owner opened something else. Talk about that instead.
                silence()
                begin(threadID: store.selectedThreadID)
                if state != .starting { state = .listening }
            }
        }
        guard let threadID else { return }
        for message in store.messages[threadID] ?? [] where message.role == .andy && !known.contains(message.id) {
            let done = message.status != .streaming
            var sentences = VoiceSegments.sentences(AndyText.spoken(message.text, streaming: !done)).map(\.text)
            if !done { sentences = Array(sentences.dropLast()) }
            let said = spokenCount[message.id] ?? 0
            if sentences.count > said {
                spokenCount[message.id] = sentences.count
                say(Array(sentences[said...]))
            }
            if done { known.insert(message.id) }
        }
        let run = store.activeRun(in: threadID)
        if let approval = run?.approval, approval.status == .pending, announcedApproval != approval.id {
            announcedApproval = approval.id
            say([approval.smart.headline, "It is on your screen."])
        }
        if let failed = store.runs.first(where: { $0.threadID == threadID && $0.status == .failed }),
           failed.updatedAt > began, announcedFailure != failed.id {
            announcedFailure = failed.id
            say(["That did not finish. The reason is on your screen."])
        }
        rest()
    }

    /// Back to listening or thinking when there is nothing left to say.
    private func rest() {
        guard state != .off, state != .starting, waiting.isEmpty, playing.isEmpty else { return }
        let busy = threadID.flatMap { store?.activeRun(in: $0) }.map { $0.status != .waiting } ?? false
        let next: State = busy ? .thinking : .listening
        if state == .thinking, !busy, threadID == nil { return }
        guard state != next else { return }
        // Start clean after Andy speaks, so none of his words are heard as ours.
        if state == .speaking, heard.isEmpty, !muted, store?.fixtureMode != true { try? listen() }
        state = next
    }

    // MARK: Speaking

    private func say(_ sentences: [String]) {
        let useful = sentences.filter { $0.contains(where: { $0.isLetter || $0.isNumber }) }
        guard !useful.isEmpty else { return }
        waiting += useful
        guard speechTask == nil else { return }
        let token = UUID()
        playbackID = token
        speechTask = Task { [weak self] in await self?.pump(token) }
    }

    /// Fetches one piece ahead of what is playing, so pieces join up.
    private func pump(_ token: UUID) async {
        while playbackID == token, active {
            if waiting.isEmpty { break }
            if playing.count >= 2 {
                try? await Task.sleep(for: .milliseconds(60))
                continue
            }
            // The first piece is one sentence, for a fast start.
            var piece = waiting.removeFirst()
            while !playing.isEmpty, let next = waiting.first, piece.count + next.count < 260 {
                piece += " " + next
                waiting.removeFirst()
            }
            playing.append(piece)
            let buffers = await audio(for: piece)
            guard playbackID == token else { return }
            guard !buffers.isEmpty else {
                playing.removeAll { $0 == piece }
                continue
            }
            if state != .speaking { state = .speaking }
            if playing.first == piece { caption = piece }
            if !player.isPlaying { player.play() }
            for (index, buffer) in buffers.enumerated() {
                if index < buffers.count - 1 {
                    player.scheduleBuffer(buffer, completionHandler: nil)
                } else {
                    player.scheduleBuffer(buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack) { @Sendable [weak self] _ in
                        Task { @MainActor [weak self] in self?.finished(token) }
                    }
                }
            }
        }
        if playbackID == token {
            speechTask = nil
            rest()
        }
    }

    private func finished(_ token: UUID) {
        guard playbackID == token else { return }
        if !playing.isEmpty { playing.removeFirst() }
        if let next = playing.first { caption = next }
        rest()
    }

    private func interrupt() {
        silence()
        if let threadID, let store {
            // The rest of this reply is on screen; do not go back to it.
            for message in store.messages[threadID] ?? [] { known.insert(message.id) }
        }
        caption = ""
        state = .listening
        lastChange = Date()
    }

    private func silence() {
        playbackID = UUID()
        speechTask?.cancel()
        speechTask = nil
        waiting = []
        playing = []
        if engine.isRunning {
            player.stop()
            player.play()
        }
    }

    // MARK: Making the sound

    static let voices: [(id: String, name: String)] = [
        ("peter", "Peter"), ("paul", "Paul"), ("michael", "Michael"), ("charles", "Charles"), ("bill", "Bill"), ("eve", "Eve"), ("jane", "Jane"), ("fay", "Fay"),
        ("emma", "Emma"), ("heart", "Heart"), ("phone", "This iPhone")
    ]

    /// A voice that no longer exists becomes the first one.
    static func chosen(_ id: String?) -> String { voices.first { $0.id == id }?.id ?? voices[0].id }

    private func audio(for text: String) async -> [AVAudioPCMBuffer] {
        let defaults = UserDefaults.standard
        let voice = Self.chosen(defaults.string(forKey: "andy-voice"))
        let speed = defaults.object(forKey: "andy-voice-speed") as? Double ?? 1.0
        if voice != "phone", let store, store.capabilities.speech,
           let data = try? await store.speech(text, voice: voice, speed: speed),
           let buffer = decode(data) {
            return [buffer]
        }
        return await phoneVoice(text, speed: speed)
    }

    private func decode(_ data: Data) -> AVAudioPCMBuffer? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("andy-\(UUID().uuidString).mp3")
        defer { try? FileManager.default.removeItem(at: url) }
        guard (try? data.write(to: url)) != nil, let file = try? AVAudioFile(forReading: url),
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buffer)) != nil else { return nil }
        return convert(buffer)
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard buffer.frameLength > 0 else { return nil }
        if buffer.format == playFormat { return buffer }
        guard let converter = AVAudioConverter(from: buffer.format, to: playFormat) else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * playFormat.sampleRate / buffer.format.sampleRate) + 1024
        guard let out = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: capacity) else { return nil }
        var used = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if used {
                status.pointee = .endOfStream
                return nil
            }
            used = true
            status.pointee = .haveData
            return buffer
        }
        return error == nil && out.frameLength > 0 ? out : nil
    }

    /// Apple's voice through the same player, so echo handling still applies.
    private func phoneVoice(_ text: String, speed: Double) async -> [AVAudioPCMBuffer] {
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.hasPrefix(Locale.current.language.languageCode?.identifier ?? "en") }
            .max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: "en-US")
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * Float(min(1.3, max(0.8, speed)))
        let box = AndySpeechBox()
        let raw = await withCheckedContinuation { (next: CheckedContinuation<[AVAudioPCMBuffer], Never>) in
            box.finish = { next.resume(returning: $0) }
            backup.write(utterance) { @Sendable buffer in
                if let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength > 0 { box.add(pcm) } else { box.end() }
            }
            Task {
                try? await Task.sleep(for: .seconds(10))
                box.end()
            }
        }
        return raw.compactMap(convert)
    }
}

private enum AndyVoiceError: Error { case noMicrophone, noRecognizer }

/// Collects synthesised audio and answers exactly once.
private final class AndySpeechBox: @unchecked Sendable {
    private let lock = NSLock()
    private var buffers: [AVAudioPCMBuffer] = []
    var finish: (([AVAudioPCMBuffer]) -> Void)?

    func add(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        buffers.append(buffer)
        lock.unlock()
    }

    func end() {
        lock.lock()
        let done = finish
        finish = nil
        let all = buffers
        lock.unlock()
        done?(all)
    }
}

/// The judgement calls, kept apart from the audio so they can be tested.
enum AndyVoiceRules {
    /// The newest step nobody has heard yet, or a sign of life after a longer silence. Nil while there is no need to speak.
    static func narration(steps: [String], said: [String], silence: TimeInterval) -> String? {
        guard silence > 6 else { return nil }
        if let step = steps.last(where: { !AndyStepWords.isFiller($0) }) {
            let words = step.trimmingCharacters(in: CharacterSet(charactersIn: ".… ")) + "."
            if !said.contains(words) { return words }
        }
        guard silence > 20 else { return nil }
        let signs = ["Still on it.", "This one takes a moment. I am still working.", "Still going. I will tell you as soon as I have it."]
        return signs[said.count % signs.count]
    }

    static func words(_ text: String) -> [String] {
        text.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted.subtracting(CharacterSet(charactersIn: "'’")))
            .filter { !$0.isEmpty }
    }

    /// True when the owner is talking over Andy, not when the microphone
    /// caught a little of what Andy is saying.
    static func interrupts(_ text: String, saying: String) -> Bool {
        let said = words(text)
        if let first = said.first, ["stop", "wait", "andy", "hold", "pause"].contains(first) { return true }
        guard said.count >= 2 else { return false }
        let own = Set(words(saying))
        let fresh = said.filter { !own.contains($0) }.count
        return fresh >= 2 && Double(fresh) / Double(said.count) >= 0.5
    }

    /// The new words once a leading piece of Andy's own speech is taken off.
    static func removing(_ echo: String, from text: String) -> String {
        guard !echo.isEmpty, text.count > echo.count, text.lowercased().hasPrefix(echo.lowercased()) else {
            return text.lowercased() == echo.lowercased() ? "" : text
        }
        return String(text.dropFirst(echo.count)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func isStop(_ text: String) -> Bool {
        ["stop", "wait", "pause", "hold on", "never mind", "nevermind", "okay stop", "andy stop", "stop andy"].contains(words(text).joined(separator: " "))
    }

    /// How long a silence ends the turn. Longer when the sentence is open.
    static func pause(after text: String) -> TimeInterval {
        let last = words(text).last ?? ""
        if ["and", "but", "so", "or", "the", "a", "to", "with", "because", "um", "uh", "like", "then", "for", "of", "in", "is"].contains(last) { return 2.0 }
        if let end = text.last, ".?!".contains(end) { return 0.85 }
        return 1.15
    }
}
