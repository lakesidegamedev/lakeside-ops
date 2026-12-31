import SwiftUI
import UIKit

/// Voice, full screen: the orb, the words, and three buttons.
struct AndyVoiceView: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var voice: AndyVoice

    private var approval: AndyApproval? {
        guard let approval = store.currentRun?.approval, approval.status == .pending else { return nil }
        return approval
    }

    var body: some View {
        ZStack {
            AndyVeil(energy: voice.state == .speaking ? 0.6 : 0.3, warm: approval == nil ? 0 : 0.8, moving: true)
            VStack(spacing: 0) {
                Text(store.currentThread?.title ?? "New conversation")
                    .font(.subheadline)
                    .foregroundStyle(AndyTheme.muted)
                    .lineLimit(1)
                    .padding(.top, 20)
                    .padding(.horizontal, 60)
                Spacer(minLength: 12)
                Button { voice.tap() } label: {
                    AndyOrb(size: 290, energy: energy, warm: approval == nil ? 0 : 0.8, storm: storm, liveEnergy: { [weak voice] in voice?.level ?? 0 })
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel(voice.state == .speaking ? "Interrupt Andy" : "Send")
                .accessibilityIdentifier("andy-voice-orb")
                VStack(spacing: 10) {
                    Text(status)
                        .font(.subheadline)
                        .foregroundStyle(AndyTheme.muted)
                        .accessibilityIdentifier("andy-voice-state")
                    Text(words)
                        .font(.title3)
                        .multilineTextAlignment(.center)
                        .lineLimit(5)
                        .truncationMode(.head)
                        .contentTransition(.opacity)
                        .animation(AndyMotion.fade, value: words)
                        .frame(maxWidth: .infinity, minHeight: 116, alignment: .top)
                }
                .padding(.horizontal, 30)
                .padding(.top, 16)
                Spacer(minLength: 8)
                if let approval {
                    Button { voice.docked = true } label: {
                        HStack(spacing: 12) {
                            AndyStateRing(status: .waiting)
                            Text(approval.smart.headline).font(.subheadline.weight(.medium)).lineLimit(2).multilineTextAlignment(.leading)
                            Spacer(minLength: 6)
                            Text("Review").font(.subheadline.weight(.semibold))
                        }
                        .padding(16)
                        .andyGlass(radius: 24, interactive: true)
                    }
                    .buttonStyle(AndyPress(glass: true))
                    .padding(.horizontal, 20)
                    .padding(.bottom, 18)
                }
                HStack(spacing: 34) {
                    control(voice.muted ? "mic.slash.fill" : "mic", voice.muted ? "Unmute" : "Mute", bright: voice.muted) { voice.toggleMute() }
                    control("text.bubble", "Show the conversation") { voice.docked = true }
                    control("xmark", "End") { voice.end() }
                }
                .padding(.bottom, 22)
            }
        }
        .foregroundStyle(AndyTheme.text)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-voice")
    }

    private var energy: Double {
        switch voice.state {
        case .speaking: return 0.22
        case .thinking: return 0.7
        default: return 0.1
        }
    }

    private var storm: Double {
        switch voice.state {
        case .thinking: return store.currentRun?.storm ?? 1
        case .speaking: return 0.15
        default: return 0
        }
    }

    private var status: String {
        if voice.muted { return "Muted" }
        switch voice.state {
        case .off, .starting: return "Starting"
        case .listening: return "Listening"
        case .thinking: return store.currentRun?.doing ?? "Reading your message…"
        case .speaking: return "Talk any time"
        }
    }

    private var words: String {
        if !voice.heard.isEmpty { return voice.heard }
        if !voice.caption.isEmpty { return voice.caption }
        return voice.state == .listening ? "Go ahead." : ""
    }

    private func control(_ symbol: String, _ label: String, bright: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 21, weight: .medium))
                .foregroundStyle(bright ? AndyTheme.onPrimary : AndyTheme.text)
                .frame(width: 62, height: 62)
                .background { if bright { Circle().fill(AndyTheme.primary) } }
                .andyGlass(radius: 31, interactive: true)
                .contentShape(Circle())
        }
        .buttonStyle(AndyPress(depth: 0.93, glass: true))
        .accessibilityLabel(label)
        .accessibilityIdentifier("andy-voice-\(label == "End" ? "end" : label == "Show the conversation" ? "dock" : "mute")")
    }
}

/// Voice kept to one bar in place of the composer, with the chat in view.
struct AndyVoiceBar: View {
    @EnvironmentObject private var voice: AndyVoice

    var body: some View {
        HStack(spacing: 10) {
            Button { voice.docked = false } label: {
                HStack(spacing: 8) {
                    AndyOrb(size: 46, energy: voice.state == .thinking ? 0.75 : 0.15, storm: voice.state == .thinking ? 1 : 0, liveEnergy: { [weak voice] in voice?.level ?? 0 })
                    Text(line).font(.subheadline).foregroundStyle(voice.heard.isEmpty ? AndyTheme.muted : AndyTheme.text).lineLimit(1).truncationMode(.head)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            .accessibilityLabel("Voice full screen")
            icon(voice.muted ? "mic.slash.fill" : "mic", voice.muted ? "Unmute" : "Mute") { voice.toggleMute() }
            icon("xmark", "End voice") { voice.end() }
        }
        .padding(.horizontal, 7)
        .frame(height: 58)
        .andyGlass(radius: 29)
        .accessibilityIdentifier("andy-voice-bar")
    }

    private var line: String {
        if voice.muted { return "Muted" }
        if !voice.heard.isEmpty { return voice.heard }
        switch voice.state {
        case .speaking: return "Talk any time"
        case .thinking: return "Thinking"
        default: return "Listening"
        }
    }

    private func icon(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 17, weight: .medium)).frame(width: 42, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(label)
    }
}
