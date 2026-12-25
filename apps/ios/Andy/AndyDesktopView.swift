import SwiftUI
import WebKit

struct AndyDesktopView: View {
    @EnvironmentObject private var store: AndyStore
    @State private var fullScreen = false
    @State private var webLoading = false
    @State private var webError: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                header
                desktopSurface
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                quickBar
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 10)
            .andyScreen(background: false)
            .toolbar(.hidden, for: .navigationBar)
            .task {
                await store.loadDesktopSession()
            }
            .fullScreenCover(isPresented: $fullScreen) {
                AndyDesktopFullScreen(
                    url: store.desktopSession?.url,
                    reloadToken: store.desktopReloadToken,
                    onReload: { Task { await store.loadDesktopSession(force: true) } },
                    onDismiss: { fullScreen = false }
                )
            }
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Screen")
                    .font(.system(.largeTitle, design: .rounded).weight(.bold))
                    .foregroundStyle(AndyTheme.text)
                    .accessibilityIdentifier("andy-desktop-title")
                HStack(spacing: 6) {
                    Circle()
                        .fill(statusColor)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                    Text(statusText)
                        .font(.footnote)
                        .foregroundStyle(AndyTheme.muted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            HStack(spacing: 8) {
                if let url = store.desktopSession?.url {
                    ShareLink(item: url) {
                        actionPill(symbol: "square.and.arrow.up", label: "Share live link")
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-desktop-share")
                }
                Button {
                    webError = nil
                    Task { await store.loadDesktopSession(force: true) }
                } label: {
                    actionPill(symbol: "arrow.clockwise", label: "Reconnect desktop")
                }
                .buttonStyle(.plain)
                .disabled(store.desktopLoading)
                .accessibilityIdentifier("andy-desktop-reload")

                Button {
                    fullScreen = true
                } label: {
                    actionPill(symbol: "arrow.up.left.and.arrow.down.right", label: "Full screen")
                }
                .buttonStyle(.plain)
                .disabled(store.desktopSession == nil)
                .accessibilityIdentifier("andy-desktop-fullscreen")
            }
        }
    }

    private var statusColor: Color {
        if store.fixtureMode { return AndyTheme.muted }
        if store.desktopError != nil || webError != nil { return AndyTheme.danger }
        if store.desktopLoading || webLoading { return AndyTheme.warning }
        return store.desktopSession != nil ? AndyTheme.healthy : AndyTheme.muted
    }

    private var statusText: String {
        if store.fixtureMode { return "Preview mode · Connect to control live desktop" }
        if let err = store.desktopError ?? webError { return err }
        if store.desktopLoading || webLoading { return "Connecting to Andy's live desktop…" }
        if store.desktopSession != nil { return "Live · Interactive remote control" }
        return "Ready to connect"
    }

    private func actionPill(symbol: String, label: String) -> some View {
        Image(systemName: symbol)
            .font(.callout.weight(.semibold))
            .foregroundStyle(AndyTheme.text)
            .frame(width: 38, height: 38)
            .background(AndyTheme.surface, in: Circle())
            .overlay(Circle().strokeBorder(AndyTheme.border.opacity(0.75), lineWidth: 0.75))
            .contentShape(Circle())
            .accessibilityLabel(label)
    }

    @ViewBuilder private var desktopSurface: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(AndyTheme.surface)

            if store.fixtureMode {
                previewCard
            } else if let url = store.desktopSession?.url {
                AndyDesktopWebView(
                    url: url,
                    reloadToken: store.desktopReloadToken,
                    isLoading: $webLoading,
                    loadError: $webError
                )
                .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            } else if store.desktopLoading {
                VStack(spacing: 12) {
                    AndySpinner(tint: AndyTheme.accent, size: 22)
                    Text("Opening Andy's live desktop…")
                        .font(.callout.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                }
            } else {
                VStack(spacing: 12) {
                    Image(systemName: "display.trianglebadge.exclamationmark")
                        .font(.system(size: 32))
                        .foregroundStyle(AndyTheme.warning)
                        .accessibilityHidden(true)
                    Text(store.desktopError ?? "Live desktop is not connected yet.")
                        .font(.callout)
                        .foregroundStyle(AndyTheme.text)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                    Button {
                        Task { await store.loadDesktopSession(force: true) }
                    } label: {
                        Text("Reconnect")
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(AndyTheme.onAccent)
                            .padding(.horizontal, 18)
                            .padding(.vertical, 10)
                            .background(AndyTheme.accent, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("andy-desktop-retry")
                }
            }

            if webLoading && store.desktopSession != nil {
                VStack(spacing: 8) {
                    AndySpinner(tint: AndyTheme.accent, size: 18)
                    Text("Loading remote display…")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .andyCard(radius: 14)
            }
        }
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(AndyTheme.border.opacity(0.75), lineWidth: 0.75)
        )
    }

    private var previewCard: some View {
        VStack(spacing: 14) {
            Image(systemName: "display")
                .font(.system(size: 38, weight: .medium))
                .foregroundStyle(AndyTheme.accent)
                .accessibilityHidden(true)
            Text("Andy's Live Desktop")
                .font(.system(.headline, design: .rounded).weight(.bold))
                .foregroundStyle(AndyTheme.text)
            Text("Watch Andy work on the live Linux desktop, open the Lakeside Launcher or AHD in Chromium, and take over remote control anytime.")
                .font(.callout)
                .foregroundStyle(AndyTheme.muted)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("andy-desktop-preview")
    }

    private var quickBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                quickChip("Open Launcher", symbol: "gamecontroller.fill") {
                    store.askAndy(prompt: "Open the Lakeside Launcher on the live desktop and screenshot it.")
                }
                quickChip("Open AHD", symbol: "safari.fill") {
                    store.askAndy(prompt: "Open https://www.ahousedividedgame.com on the live desktop and screenshot it.")
                }
                quickChip("Screenshot", symbol: "camera.viewfinder") {
                    store.askAndy(prompt: "Take a screenshot of the live desktop.")
                }
                if let url = store.desktopSession?.url {
                    Link(destination: url) {
                        HStack(spacing: 6) {
                            Image(systemName: "arrow.up.right.square")
                                .font(.caption.weight(.semibold))
                            Text("Open in Safari")
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(AndyTheme.text)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 36)
                        .andyCard(radius: 18)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func quickChip(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button {
            AndyHaptics.light()
            action()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.accent)
                Text(title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AndyTheme.text)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .andyCard(radius: 18)
        }
        .buttonStyle(.plain)
    }
}

private struct AndyDesktopFullScreen: View {
    let url: URL?
    let reloadToken: Int
    let onReload: () -> Void
    let onDismiss: () -> Void
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            if let url {
                AndyDesktopWebView(
                    url: url,
                    reloadToken: reloadToken,
                    isLoading: $loading,
                    loadError: $error
                )
                .ignoresSafeArea(edges: .bottom)
            }
            HStack(spacing: 8) {
                if let url {
                    ShareLink(item: url) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 34, height: 34)
                            .background(.ultraThinMaterial, in: Circle())
                    }
                }
                Button(action: onReload) {
                    Image(systemName: "arrow.clockwise")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(.ultraThinMaterial, in: Circle())
                }
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(.ultraThinMaterial, in: Circle())
                }
                .accessibilityLabel("Close full screen")
            }
            .padding(12)
        }
    }
}

private struct AndyDesktopWebView: UIViewRepresentable {
    let url: URL
    let reloadToken: Int
    @Binding var isLoading: Bool
    @Binding var loadError: String?

    func makeCoordinator() -> Coordinator {
        Coordinator(allowedHost: url.host?.lowercased(), isLoading: $isLoading, loadError: $loadError)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.bounces = false
        view.allowsBackForwardNavigationGestures = false
        context.coordinator.lastLoadedKey = loadKey
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.allowedHost = url.host?.lowercased()
        if context.coordinator.lastLoadedKey != loadKey {
            context.coordinator.lastLoadedKey = loadKey
            view.load(URLRequest(url: url))
        }
    }

    private var loadKey: String {
        "\(url.absoluteString)#\(reloadToken)"
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var allowedHost: String?
        var lastLoadedKey = ""
        private var isLoading: Binding<Bool>
        private var loadError: Binding<String?>

        init(allowedHost: String?, isLoading: Binding<Bool>, loadError: Binding<String?>) {
            self.allowedHost = allowedHost
            self.isLoading = isLoading
            self.loadError = loadError
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let target = navigationAction.request.url else { return .cancel }
            if target.scheme == "about" { return .allow }
            if let allowedHost, target.host?.lowercased() == allowedHost {
                return .allow
            }
            return .cancel
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            DispatchQueue.main.async {
                self.isLoading.wrappedValue = true
                self.loadError.wrappedValue = nil
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            DispatchQueue.main.async {
                self.isLoading.wrappedValue = false
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleError(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            handleError(error)
        }

        private func handleError(_ error: Error) {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
            DispatchQueue.main.async {
                self.isLoading.wrappedValue = false
                self.loadError.wrappedValue = error.localizedDescription
            }
        }
    }
}
