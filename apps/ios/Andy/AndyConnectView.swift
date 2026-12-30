import SwiftUI

struct AndyConnectView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var server = "https://andy.lakesidegames.net"
    @State private var code = ""
    @State private var busy = false
    @FocusState private var focused: Field?

    private enum Field: Hashable {
        case server, code
    }

    var body: some View {
        ZStack {
            AndyVeil(moving: busy)
            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 12) {
                        AndyOrb(size: 168)
                        Text("Andy")
                            .font(.system(size: 34, weight: .regular)).tracking(-1)
                            .foregroundStyle(AndyTheme.text)
                            .accessibilityIdentifier("andy-connect-title")
                        Text("Pair this phone once and you are in.")
                            .font(.callout)
                            .foregroundStyle(AndyTheme.muted)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.top, 20)

                    VStack(alignment: .leading, spacing: 16) {
                        fieldLabel("Server")
                        TextField("Server address", text: $server, prompt: Text("https://andy.example.com").foregroundColor(AndyTheme.muted))
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focused, equals: .server)
                            .submitLabel(.next)
                            .onSubmit { focused = .code }
                            .andyField()
                            .accessibilityIdentifier("andy-server")

                        fieldLabel("Pairing code")
                        TextField("Pairing code", text: $code, prompt: Text("ABCD-EFGH").foregroundColor(AndyTheme.muted))
                            .textContentType(.oneTimeCode)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .focused($focused, equals: .code)
                            .submitLabel(.go)
                            .onSubmit { connect() }
                            .andyField()
                            .accessibilityIdentifier("andy-pairing-code")

                        if let error = store.connectError {
                            Label(error, systemImage: "exclamationmark.triangle.fill")
                                .font(.caption)
                                .foregroundStyle(AndyTheme.warning)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("andy-connect-error")
                        }

                        Button { connect() } label: {
                            if busy { ProgressView().tint(AndyTheme.onPrimary) } else { Text("Connect") }
                        }
                        .buttonStyle(AndyPill(wide: true))
                        .disabled(busy)
                        .accessibilityIdentifier("andy-connect")

                        Text("Get a one-time code from your Andy server. It works once and expires quickly.")
                            .font(.caption)
                            .foregroundStyle(AndyTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(18)
                    .andyCard(radius: 26)
                    .frame(maxWidth: 480)
                    .frame(maxWidth: .infinity)

                    #if DEBUG
                    Button {
                        store.openPreview()
                    } label: {
                        Text("Look around with sample data")
                    }
                    .buttonStyle(AndyPill(solid: false))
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
            .font(.footnote)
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

private struct AndyFieldModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.body)
            .foregroundStyle(AndyTheme.text)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(AndyTheme.hairline, lineWidth: 0.75)
            )
    }
}

private extension View {
    func andyField() -> some View {
        modifier(AndyFieldModifier())
    }
}
