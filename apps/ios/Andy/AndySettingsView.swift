import SwiftUI

enum AndyAppearance: String, CaseIterable, Identifiable {
    case system, light, dark

    static let defaultValue = AndyAppearance.dark.rawValue

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

struct AndySettingsView: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var reader: AndyReader
    @ObservedObject private var push = AndyPush.shared
    @AppStorage("andy-look") private var appearance = AndyAppearance.defaultValue
    @AppStorage(AndyHue.key) private var tone = AndyHue.ice.rawValue
    @AppStorage(AndyGlow.key) private var glow = AndyGlow.soft.rawValue
    @AppStorage("andy-voice") private var voice = "peter"
    @AppStorage("andy-voice-speed") private var speed = 1.0
    @State private var confirmSignOut = false
    let startWithUsage: Bool
    @State private var showUsage: Bool

    init(startWithUsage: Bool = false) {
        self.startWithUsage = startWithUsage
        _showUsage = State(initialValue: startWithUsage)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                AndySheetHeader(title: "Settings")
                section("Look") {
                    Picker("Look", selection: $appearance) {
                        ForEach(AndyAppearance.allCases) { Text($0.title).tag($0.rawValue) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("andy-appearance")
                    HStack {
                        Text("Colour").font(.callout)
                        Spacer()
                        HStack(spacing: 4) {
                            ForEach(AndyHue.allCases) { item in
                                Button { tone = item.rawValue; AndyHaptics.tick() } label: {
                                    Circle().fill(item.swatch).frame(width: 24, height: 24)
                                        .overlay(Circle().strokeBorder(AndyTheme.text, lineWidth: tone == item.rawValue ? 2 : 0).padding(-4))
                                        .frame(width: 38, height: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(item.title)
                                .accessibilityAddTraits(tone == item.rawValue ? .isSelected : [])
                                .accessibilityIdentifier("andy-tone-\(item.rawValue)")
                            }
                        }
                    }
                    if store.capabilities.desk {
                        HStack(spacing: 14) {
                            Text("Glow with Ultra").font(.callout).fixedSize()
                            Picker("Glow with Ultra", selection: $glow) {
                                ForEach(AndyGlow.allCases) { Text($0.title).tag($0.rawValue) }
                            }
                            .pickerStyle(.segmented)
                            .accessibilityIdentifier("andy-glow")
                        }
                    }
                }
                if store.capabilities.push {
                    section("Notifications") {
                        Toggle("When something needs you", isOn: Binding(get: { push.on }, set: { push.set($0) }))
                            .tint(AndyTheme.toggle).font(.callout).accessibilityIdentifier("andy-notify")
                        if push.on, push.refused {
                            Button("Turned off in iPhone Settings. Open them") {
                                if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                            }
                            .font(.footnote).foregroundStyle(AndyTheme.warning)
                        }
                    }
                }
                section("Voice") {
                    Toggle("Speak replies in chat", isOn: $reader.on).tint(AndyTheme.toggle).font(.callout).accessibilityIdentifier("andy-speak-replies")
                    Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
                    HStack {
                        Text("Andy's voice").font(.callout)
                        Spacer()
                        Picker("Andy's voice", selection: Binding(get: { AndyVoice.chosen(voice) }, set: { voice = $0 })) {
                            ForEach(AndyVoice.voices, id: \.id) { Text($0.name).tag($0.id) }
                        }
                        .labelsHidden()
                        .accessibilityIdentifier("andy-voice-picker")
                    }
                    Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
                    HStack(spacing: 14) {
                        Text("Speed").font(.callout)
                        Slider(value: $speed, in: 0.8...1.3, step: 0.05).tint(AndyTheme.toggle)
                        Text(speed.formatted(.number.precision(.fractionLength(2)))).font(.footnote).monospacedDigit().foregroundStyle(AndyTheme.muted)
                    }
                    Text("Say \"Talk to Andy\" to Siri, or put that shortcut on the Action button.")
                        .font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
                if store.showsStudio {
                    section("Usage") {
                        Button {
                            AndyHaptics.light()
                            showUsage = true
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Usage and headroom")
                                        .font(.callout.weight(.medium))
                                        .foregroundStyle(AndyTheme.text)
                                    Text("Turns, tokens, and plan limits across models.")
                                        .font(.caption)
                                        .foregroundStyle(AndyTheme.muted)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(AndyTheme.muted)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("andy-open-usage")
                    }
                }
                section("Connection") {
                    if store.connection?.isPreview == true {
                        Text("Preview data. No server is connected.").font(.callout)
                    }
                    row("Server", store.connection?.host ?? "Not connected")
                    row("This device", store.connection?.deviceName ?? "")
                    row("Version", version)
                }
                Button("Sign out of this device") { confirmSignOut = true }
                    .buttonStyle(AndyPill(solid: false, wide: true, tint: AndyTheme.danger))
                    .accessibilityIdentifier("andy-sign-out")
            }
            .padding(16)
        }
        .sheet(isPresented: $showUsage) { AndyUsageView().environmentObject(store) }
        .confirmationDialog("Sign out of this device?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await store.disconnect() } }
        } message: {
            Text("You will need a new pairing code to connect again.")
        }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
    }

    private func section<Content: View>(_ title: String, id: String? = nil, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(title).font(.subheadline).foregroundStyle(AndyTheme.muted).padding(.leading, 5)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("andy-settings-\(id ?? title.lowercased())")
            VStack(alignment: .leading, spacing: 13) { content() }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .andyCard(radius: 24)
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(AndyTheme.muted)
            Spacer(minLength: 10)
            Text(value).multilineTextAlignment(.trailing)
        }
        .font(.callout)
        .accessibilityElement(children: .combine)
    }
}
