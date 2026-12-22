import SwiftUI

enum AndyAppearance: String, CaseIterable, Identifiable {
    case system, light, dark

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
    @AppStorage("andy-appearance") private var appearance = AndyAppearance.system.rawValue
    @AppStorage("andy-notify-approvals") private var notifyApprovals = true
    @AppStorage("andy-notify-replies") private var notifyReplies = true
    @State private var confirmSignOut = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    profileHeader

                    settingsSection("Connection") {
                        if let connection = store.connection {
                            infoRow("Server", connection.host)
                            Divider().overlay(AndyTheme.hairline.opacity(0.6))
                            infoRow("Device", connection.deviceName)
                            Divider().overlay(AndyTheme.hairline.opacity(0.6))
                            infoRow("API", "v\(connection.apiVersion)")
                            if connection.isPreview {
                                Divider().overlay(AndyTheme.hairline.opacity(0.6))
                                HStack(spacing: 8) {
                                    Image(systemName: "sparkles")
                                        .foregroundStyle(AndyTheme.warning)
                                        .accessibilityHidden(true)
                                    Text("Preview data. No server is connected.")
                                        .font(.caption)
                                        .foregroundStyle(AndyTheme.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        } else {
                            Text("Not connected")
                                .font(.callout)
                                .foregroundStyle(AndyTheme.muted)
                        }
                    }

                    settingsSection("Notifications") {
                        toggleRow(
                            title: "Approvals",
                            detail: "Tell me when Andy needs an exact decision.",
                            isOn: $notifyApprovals,
                            identifier: "andy-pref-approvals"
                        )
                        Divider().overlay(AndyTheme.hairline.opacity(0.6))
                        toggleRow(
                            title: "Replies",
                            detail: "Tell me when an answer is ready.",
                            isOn: $notifyReplies,
                            identifier: "andy-pref-replies"
                        )
                        Text("Push registration starts when the Andy app service is connected.")
                            .font(.caption2)
                            .foregroundStyle(AndyTheme.muted)
                    }

                    settingsSection("Appearance") {
                        Picker("Theme", selection: $appearance) {
                            ForEach(AndyAppearance.allCases) { option in
                                Text(option.title).tag(option.rawValue)
                            }
                        }
                        .pickerStyle(.segmented)
                        .accessibilityIdentifier("andy-appearance")
                    }

                    settingsSection("About") {
                        infoRow("Version", Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0")
                        Divider().overlay(AndyTheme.hairline.opacity(0.6))
                        infoRow("App API", "v1")
                        Divider().overlay(AndyTheme.hairline.opacity(0.6))
                        Text("Approvals apply only to the exact step Andy already offered. Andy never starts a new action from a phone approval.")
                            .font(.caption)
                            .foregroundStyle(AndyTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    Button(role: .destructive) {
                        confirmSignOut = true
                    } label: {
                        HStack {
                            Image(systemName: "rectangle.portrait.and.arrow.right")
                            Text("Sign out of this device")
                            Spacer()
                        }
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(AndyTheme.danger)
                        .padding(15)
                        .frame(maxWidth: .infinity)
                        .background(AndyTheme.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .strokeBorder(AndyTheme.danger.opacity(0.18), lineWidth: 0.75)
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-sign-out")
                }
                .padding(16)
            }
            .andyScreen(background: false)
            .navigationTitle("You")
            .navigationBarTitleDisplayMode(.large)
            .confirmationDialog("Sign out of this device?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) {
                    Task { await store.disconnect() }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You will need a new pairing code to connect this device again.")
            }
        }
    }

    private var profileHeader: some View {
        HStack(spacing: 14) {
            AndyMark(size: 54)
            VStack(alignment: .leading, spacing: 3) {
                Text("Andy")
                    .font(.system(.title2, design: .rounded).weight(.bold))
                    .foregroundStyle(AndyTheme.text)
                Text("Your private staff assistant, on your phone.")
                    .font(.footnote)
                    .foregroundStyle(AndyTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyGlass(radius: 24)
    }

    private func settingsSection<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.caption.weight(.semibold))
                .textCase(.uppercase)
                .tracking(0.7)
                .foregroundStyle(AndyTheme.muted)
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("andy-settings-\(title.lowercased())")
            VStack(alignment: .leading, spacing: 12) {
                content()
            }
            .padding(15)
            .frame(maxWidth: .infinity, alignment: .leading)
            .andyCard(radius: 20)
        }
    }

    private func infoRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(.callout)
                .foregroundStyle(AndyTheme.muted)
            Spacer(minLength: 8)
            Text(value)
                .font(.callout.weight(.medium))
                .foregroundStyle(AndyTheme.text)
                .multilineTextAlignment(.trailing)
        }
        .accessibilityElement(children: .combine)
    }

    private func toggleRow(title: String, detail: String, isOn: Binding<Bool>, identifier: String) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.callout.weight(.medium))
                    .foregroundStyle(AndyTheme.text)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(AndyTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(AndyTheme.accent)
        .accessibilityIdentifier(identifier)
    }
}
