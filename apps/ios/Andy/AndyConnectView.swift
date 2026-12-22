import SwiftUI

struct AndyConnectView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var server = ""
    @State private var code = ""
    @State private var busy = false
    @FocusState private var focused: Field?

    private enum Field: Hashable {
        case server, code
    }

    var body: some View {
        ZStack {
            AndyAmbientBackground()
            ScrollView {
                VStack(spacing: 26) {
                    VStack(spacing: 12) {
                        AndyMark(size: 76)
                        Text("Andy")
                            .font(.system(.largeTitle, design: .rounded).weight(.bold))
                            .foregroundStyle(AndyTheme.text)
                            .accessibilityIdentifier("andy-connect-title")
                        Text("Your private staff assistant, on your phone.")
                            .font(.callout)
                            .foregroundStyle(AndyTheme.muted)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.top, 42)

                    VStack(alignment: .leading, spacing: 16) {
                        fieldLabel("Server")
                        TextField("https://andy.example.com", text: $server)
                            .textFieldStyle(.plain)
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focused, equals: .server)
                            .submitLabel(.next)
                            .onSubmit { focused = .code }
                            .padding(.horizontal, 13)
                            .frame(minHeight: 48)
                            .background(AndyTheme.raised.opacity(0.76), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 13, style: .continuous)
                                    .strokeBorder(AndyTheme.border.opacity(0.45), lineWidth: 0.75)
                            )
                            .accessibilityIdentifier("andy-server")

                        fieldLabel("Pairing code")
                        TextField("ABCD-EFGH", text: $code)
                            .textFieldStyle(.plain)
                            .textContentType(.oneTimeCode)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .focused($focused, equals: .code)
                            .submitLabel(.go)
                            .onSubmit { connect() }
                            .padding(.horizontal, 13)
                            .frame(minHeight: 48)
                            .background(AndyTheme.raised.opacity(0.76), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 13, style: .continuous)
                                    .strokeBorder(AndyTheme.border.opacity(0.45), lineWidth: 0.75)
                            )
                            .accessibilityIdentifier("andy-pairing-code")

                        if let error = store.connectError {
                            Label(error, systemImage: "exclamationmark.triangle.fill")
                                .font(.caption)
                                .foregroundStyle(AndyTheme.warning)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("andy-connect-error")
                        }

                        Button {
                            connect()
                        } label: {
                            HStack(spacing: 8) {
                                if busy {
                                    ProgressView()
                                        .tint(AndyTheme.onAccent)
                                } else {
                                    Image(systemName: "link")
                                }
                                Text("Connect")
                                    .font(.callout.weight(.semibold))
                                Spacer(minLength: 0)
                                Image(systemName: "arrow.right")
                                    .font(.caption.weight(.bold))
                            }
                            .foregroundStyle(AndyTheme.onAccent)
                            .padding(.horizontal, 15)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(AndyTheme.accent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                        .accessibilityIdentifier("andy-connect")

                        Text("Create a one-time pairing code on your Andy server. This device keeps its own token in Keychain and never stores your server password.")
                            .font(.caption)
                            .foregroundStyle(AndyTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(18)
                    .andyGlass(radius: 26)
                    .frame(maxWidth: 480)
                    .frame(maxWidth: .infinity)

                    #if DEBUG
                    Button {
                        store.openPreview()
                    } label: {
                        Label("Preview the app shell", systemImage: "eye")
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(AndyTheme.text)
                            .padding(.horizontal, 18)
                            .frame(minHeight: 44)
                            .background(AndyTheme.card.opacity(0.72), in: Capsule())
                            .overlay(Capsule().strokeBorder(AndyTheme.border.opacity(0.45), lineWidth: 0.75))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-preview")
                    #endif
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 40)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .foregroundStyle(AndyTheme.text)
    }

    private func fieldLabel(_ text: String) -> some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .textCase(.uppercase)
            .tracking(0.6)
            .foregroundStyle(AndyTheme.muted)
    }

    private func connect() {
        guard !busy else { return }
        busy = true
        focused = nil
        Task { @MainActor in
            await store.connect(server: server, code: code)
            busy = false
        }
    }
}
