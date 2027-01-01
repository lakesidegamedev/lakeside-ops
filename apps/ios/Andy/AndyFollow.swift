import CryptoKit
import LakesideCore
import SwiftUI

/// One follow-up: what the button says, what is sent when it is tapped, and the kind of job behind it, if any.
struct AndyNext: Hashable, Sendable {
    let label: String
    let say: String
    let job: String

    init(_ label: String, say: String? = nil, job: String = "") {
        self.label = label
        self.say = say ?? label
        self.job = job
    }

    init?(_ value: JSONValue) {
        guard let label = nonempty(value) ?? nonempty(value["label"]) else { return nil }
        self.init(label, say: nonempty(value["say"]), job: value["do"].string)
    }

    var symbol: String? {
        switch job {
        case "review": "eye"
        case "audit": "checkmark.shield"
        case "live": "paperplane"
        case "fix": "wrench.adjustable"
        case "test": "gamecontroller"
        case "watch": "clock"
        case "thread": "plus.bubble"
        case "undo": "arrow.uturn.backward"
        default: nil
        }
    }
}

/// What could come next after a reply. Shown for a while, then out of the way,
/// and back again when the owner scrolls at the end of the chat.
@MainActor
final class AndyFollowUpState: ObservableObject {
    static let stay: Duration = .seconds(15)
    @Published private(set) var steps: [AndyNext] = []
    @Published private(set) var visible = false
    private var source: String?
    private var timer: Task<Void, Never>?

    func offer(_ message: AndyMessage?) {
        guard message?.id != source else { return }
        source = message?.id
        timer?.cancel()
        visible = false
        steps = message.map { Self.steps(in: $0.text) } ?? []
        show()
    }

    func show() {
        guard !steps.isEmpty else { return }
        if !visible { visible = true }
        timer?.cancel()
        // Someone using VoiceOver needs longer than a glance to reach them.
        guard !UIAccessibility.isVoiceOverRunning, !AndyMotion.frozen else { return }
        timer = Task { [weak self] in
            try? await Task.sleep(for: Self.stay)
            guard !Task.isCancelled else { return }
            self?.visible = false
        }
    }

    func used() {
        timer?.cancel()
        visible = false
        steps = []
    }

    nonisolated static func steps(in text: String) -> [AndyNext] {
        for case .next(let steps) in AndyBlockParser.parse(text).reversed() { return steps }
        return []
    }
}

struct AndyFollowUps: View {
    @ObservedObject var state: AndyFollowUpState
    @ObservedObject var drafts: AndyDrafts
    let threadID: String
    /// Only under the reply they belong to. Further up they would sit on top of older words.
    let atEnd: Bool
    let onChoose: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shown: Bool { atEnd && state.visible && drafts[threadID].isEmpty }

    var body: some View {
        VStack(spacing: 0) {
            if shown {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(state.steps.enumerated()), id: \.element) { index, step in
                            AndyFollowUpButton(step: step, delay: reduceMotion || AndyMotion.frozen ? 0 : Double(index) * 0.05) {
                                AndyHaptics.light()
                                state.used()
                                onChoose(step.say)
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 3)
                }
                .scrollClipDisabled()
                .modifier(AndyAboveBox())
                .transition(.andyRise)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("andy-next")
            }
        }
        .animation(AndyMotion.settle, value: shown)
    }
}

private struct AndyFollowUpButton: View {
    let step: AndyNext
    let delay: Double
    let action: () -> Void
    @State private var landed = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                if let symbol = step.symbol {
                    Image(systemName: symbol).font(.footnote.weight(.semibold)).accessibilityHidden(true)
                }
                Text(step.label).font(.subheadline.weight(.medium)).lineLimit(1)
            }
                .foregroundStyle(AndyTheme.text)
                .padding(.horizontal, 16)
                .frame(height: 42)
                .contentShape(Capsule())
                .andyFlat(radius: 21)
        }
        .buttonStyle(AndyPress(depth: 0.95))
        .scaleEffect(landed || delay == 0 ? 1 : 0.94)
        .opacity(landed || delay == 0 ? 1 : 0)
        .onAppear { withAnimation(AndyMotion.arrive.delay(delay)) { landed = true } }
    }
}

/// Words Andy has ready for one player.
struct AndyPlayerNote: Equatable {
    let to: String
    let reason: String?
    let text: String

    init?(_ value: JSONValue) {
        guard let to = nonempty(value["to"]), let text = nonempty(value["text"]), text.count <= 1800 else { return nil }
        self.to = to
        self.text = text
        reason = nonempty(value["reason"])
    }

    /// The same card is the same message, however often it is drawn or tapped.
    var key: String {
        "note-" + SHA256.hash(data: Data((to + "\n" + text).utf8)).prefix(16).map { String($0 >> 4, radix: 16) + String($0 & 15, radix: 16) }.joined()
    }
}

struct AndyPlayerNoteCard: View {
    enum Stage: Equatable { case ready, sending, sent, failed(String) }

    let note: AndyPlayerNote
    @EnvironmentObject private var store: AndyStore
    @Environment(\.andyNames) private var names
    @State private var text = ""
    @State private var stage = Stage.ready
    @State private var editing = false
    @FocusState private var focused: Bool

    private var person: AndyName? { names.first { $0.name == note.to && $0.round } }
    private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(spacing: 12) {
                if let person { AndyFace(name: person, size: 38) }
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 7) {
                        Text(note.to).font(.subheadline.weight(.semibold))
                        if let discord = person?.discord { AndyDiscordBadge(discord: discord) }
                    }
                    if let reason = note.reason {
                        Text(reason).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            if editing {
                TextField("Message", text: $text, axis: .vertical)
                    .font(.callout)
                    .lineLimit(2...12)
                    .focused($focused)
                    .accessibilityIdentifier("andy-note-text")
            } else {
                Text(text.isEmpty ? note.text : text).font(.callout).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
            }
            if case .failed(let why) = stage { Text(why).font(.footnote).foregroundStyle(AndyTheme.warning).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 9) {
                if stage == .sent {
                    Label("Sent", systemImage: "checkmark").font(.subheadline.weight(.semibold)).foregroundStyle(AndyTheme.healthy)
                        .transition(.andyPop)
                } else {
                    if store.canMessagePlayers {
                        Button(stage == .sending ? "Sending" : "Send") { send() }
                            .buttonStyle(AndyPill())
                            .disabled(stage == .sending || words.isEmpty)
                            .accessibilityIdentifier("andy-note-send")
                    }
                    Button(editing ? "Done" : "Edit") {
                        withAnimation(AndyMotion.quick) { editing.toggle() }
                        focused = editing
                    }
                    .buttonStyle(AndyPill(solid: false))
                    .disabled(stage == .sending)
                    .accessibilityIdentifier("andy-note-edit")
                    Button("Copy") {
                        UIPasteboard.general.string = words
                        AndyHaptics.light()
                    }
                    .buttonStyle(AndyPill(solid: false))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 22)
        .animation(AndyMotion.settle, value: stage)
        .onAppear {
            if text.isEmpty { text = note.text }
            if store.sentNotes.contains(note.key) { stage = .sent }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-note")
    }

    private func send() {
        editing = false
        stage = .sending
        Task {
            do {
                try await store.sendNote(note, text: words)
                AndyHaptics.light()
                stage = .sent
            } catch {
                stage = .failed((error as? AndyAPIError)?.message ?? "This did not send. Try again in a moment.")
            }
        }
    }
}
