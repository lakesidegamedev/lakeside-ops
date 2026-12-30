import SwiftUI
import WebKit

/// One live connection to Andy's desktop, shared by every place that shows it.
/// The same web view moves between the conversation, the floating window and
/// full control, so nothing reconnects or blinks.
@MainActor
final class AndyDesktop: ObservableObject {
    enum State: Equatable { case off, connecting, live, failed(String) }
    enum Place: Int { case inline, card, floating, full }

    @Published private(set) var state: State = .off
    /// The one view that holds the picture right now.
    @Published private(set) var holder: UUID?
    @Published var pinned = false
    @Published private(set) var driving = false
    @Published var modifiers: Set<String> = []

    private(set) lazy var web: WKWebView = makeWeb()
    private var places: [(id: UUID, place: Place)] = []
    private var loadedURL: URL?
    private var idleTask: Task<Void, Never>?
    private let bridge = AndyDesktopBridge()

    private func makeWeb() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(bridge, name: "andy")
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 184), configuration: configuration)
        view.navigationDelegate = bridge
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.isUserInteractionEnabled = false
        bridge.owner = self
        return view
    }

    // MARK: Where it shows

    /// The most hands-on place wins, and the newest one when they match.
    func appear(_ id: UUID, _ place: Place) {
        places.removeAll { $0.id == id }
        places.append((id, place))
        settle()
    }

    func disappear(_ id: UUID) {
        places.removeAll { $0.id == id }
        settle()
    }

    private func settle() {
        let top = places.map(\.place.rawValue).max()
        let best = places.last { $0.place.rawValue == top }?.id
        if holder != best { holder = best }
        idleTask?.cancel()
        idleTask = nil
        guard best == nil, loadedURL != nil else { return }
        // Keep the picture warm for a moment, then stop using battery and data.
        idleTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(45))
            guard !Task.isCancelled else { return }
            self?.close()
        }
    }

    func open(using store: AndyStore, force: Bool = false) async {
        if store.fixtureMode { return }
        await store.loadDesktopSession(force: force)
        guard let session = store.desktopSession else {
            state = .failed(store.desktopError ?? "The desktop did not answer.")
            return
        }
        if !force, loadedURL == session.url, state == .live || state == .connecting { return }
        guard var parts = URLComponents(url: session.url, resolvingAgainstBaseURL: false) else { return }
        parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: "view", value: "live")]
        guard let url = parts.url else { return }
        loadedURL = session.url
        bridge.host = session.url.host?.lowercased()
        state = .connecting
        web.load(URLRequest(url: url))
    }

    func close() {
        loadedURL = nil
        state = .off
        driving = false
        modifiers = []
        web.load(URLRequest(url: URL(string: "about:blank")!))
    }

    fileprivate func report(_ name: String, detail: String) {
        guard loadedURL != nil else { return }
        switch name {
        case "live":
            state = .live
            run("window.andy.drive(\(driving))")
        case "connecting", "lost": state = .connecting
        default: state = .failed(detail.isEmpty ? "The desktop stopped answering." : detail)
        }
    }

    // MARK: Control

    func drive(_ on: Bool) {
        driving = on
        modifiers = []
        web.isUserInteractionEnabled = on
        run("window.andy && window.andy.drive(\(on)); window.andy && window.andy.quality(\(on ? 7 : 5))")
    }

    func key(_ symbol: Int) {
        let names = modifiers.map { "\"\($0)\"" }.joined(separator: ",")
        run("window.andy && window.andy.key(\(symbol), [\(names)])")
        modifiers = []
        AndyHaptics.light()
    }

    func type(_ text: String) {
        if !modifiers.isEmpty, text.count == 1, let scalar = text.lowercased().unicodeScalars.first {
            key(Int(scalar.value))
            return
        }
        call("text", text)
    }

    func paste(_ text: String) { call("paste", text) }

    /// Text goes through JSON, so quotes and newlines cannot end the script.
    private func call(_ name: String, _ text: String) {
        guard let data = try? JSONEncoder().encode([text]) else { return }
        run("window.andy && window.andy.\(name)(\(String(decoding: data, as: UTF8.self))[0])")
    }

    private func run(_ script: String) {
        web.evaluateJavaScript(script + "; undefined", completionHandler: nil)
    }
}

private final class AndyDesktopBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    weak var owner: AndyDesktop?
    var host: String?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let state = body["state"] as? String else { return }
        let detail = body["detail"] as? String ?? ""
        MainActor.assumeIsolated { owner?.report(state, detail: detail) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        decisionHandler(url.scheme == "about" || (url.scheme == "https" && url.host?.lowercased() == host) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = response.response as? HTTPURLResponse, http.statusCode >= 400 {
            MainActor.assumeIsolated { owner?.report("failed", detail: "The desktop is not running right now.") }
        }
        decisionHandler(.allow)
    }

    private func fail(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        MainActor.assumeIsolated { owner?.report("failed", detail: "Could not reach the desktop.") }
    }
}

/// Holds the shared web view while this place is the active one.
private struct AndyDesktopHost: UIViewRepresentable {
    @ObservedObject var desktop: AndyDesktop
    let id: UUID

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.clipsToBounds = true
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        guard desktop.holder == id, desktop.web.superview !== view else { return }
        desktop.web.removeFromSuperview()
        desktop.web.frame = view.bounds
        desktop.web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(desktop.web)
    }
}

/// The screen itself with its connecting and failed states.
struct AndyDesktopScreen: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var desktop: AndyDesktop
    let place: AndyDesktop.Place
    @State private var id = UUID()

    static let ratio: CGFloat = 1280.0 / 736.0

    var body: some View {
        ZStack {
            Color.black
            if store.fixtureMode {
                AndyDesktopSample()
            } else {
                AndyDesktopHost(desktop: desktop, id: id)
                    .opacity(desktop.state == .live && desktop.holder == id ? 1 : 0)
                switch desktop.state {
                case .live: EmptyView()
                case .failed(let reason):
                    VStack(spacing: 10) {
                        Text(reason).font(.footnote).multilineTextAlignment(.center).foregroundStyle(.white.opacity(0.75))
                        if place == .inline || place == .full {
                            Button("Try again") { Task { await desktop.open(using: store, force: true) } }
                                .buttonStyle(AndyPill())
                                .accessibilityIdentifier("andy-desktop-retry")
                        }
                    }
                    .padding(16)
                default:
                    HStack(spacing: 9) {
                        AndySpinner(tint: .white, size: 14)
                        if place == .inline || place == .full { Text("Connecting to the desktop").font(.footnote).foregroundStyle(.white.opacity(0.7)) }
                    }
                }
            }
        }
        .aspectRatio(Self.ratio, contentMode: .fit)
        .environment(\.colorScheme, .dark)
        .onAppear {
            desktop.appear(id, place)
            Task { await desktop.open(using: store) }
        }
        .onDisappear { desktop.disappear(id) }
    }
}

/// Preview data has no server, so it draws a plain stand-in.
private struct AndyDesktopSample: View {
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 5) {
                ForEach(0..<3) { _ in Circle().fill(.white.opacity(0.25)).frame(width: 6, height: 6) }
                RoundedRectangle(cornerRadius: 4).fill(.white.opacity(0.12)).frame(height: 10)
            }
            .padding(8)
            .background(.white.opacity(0.07))
            VStack(alignment: .leading, spacing: 9) {
                RoundedRectangle(cornerRadius: 3).fill(.white.opacity(0.55)).frame(width: 130, height: 9)
                RoundedRectangle(cornerRadius: 3).fill(.white.opacity(0.2)).frame(width: 190, height: 6)
                RoundedRectangle(cornerRadius: 3).fill(.white.opacity(0.2)).frame(width: 160, height: 6)
                RoundedRectangle(cornerRadius: 6).fill(AndyTheme.series[0]).frame(width: 54, height: 17)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .padding(.horizontal, 20)
        }
        .background(Color(red: 0.05, green: 0.06, blue: 0.10))
        .accessibilityLabel("Sample desktop")
    }
}

/// The desktop inside a conversation.
struct AndyDesktopInline: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var desktop: AndyDesktop
    let threadID: String

    var body: some View {
        VStack(spacing: 0) {
            AndyDesktopScreen(place: .inline)
                .clipShape(RoundedRectangle(cornerRadius: 21, style: .continuous))
                .contentShape(Rectangle())
                .onTapGesture { takeOver() }
            HStack(spacing: 8) {
                Circle().fill(live ? AndyTheme.healthy : AndyTheme.muted).frame(width: 8, height: 8)
                Text(live ? "Live" : "Desktop").font(.footnote.weight(.semibold))
                Text(store.usesDesktop(threadID) ? "Andy is driving" : "").font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                Spacer(minLength: 4)
                if store.desktopThreads.contains(threadID), !store.usesDesktop(threadID) {
                    small("xmark", "Hide desktop") { store.desktopThreads.remove(threadID) }
                }
                small("pip", "Keep on screen") { desktop.pinned = true }
                    .accessibilityIdentifier("andy-desktop-pin")
                Button { takeOver() } label: { Label("Take over", systemImage: "hand.point.up.left") }
                    .buttonStyle(AndyPill())
                    .accessibilityIdentifier("andy-desktop-take-over")
            }
            .padding(.leading, 10)
            .padding(.trailing, 4)
            .frame(height: 52)
        }
        .padding(6)
        .padding(.bottom, -4)
        .andyCard(radius: 27)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-desktop-inline")
    }

    private var live: Bool { store.fixtureMode || desktop.state == .live }

    private func takeOver() {
        AndyHaptics.medium()
        store.panel = .desktop
    }

    private func small(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .medium))
                .frame(width: 36, height: 36)
                .background(AndyTheme.raised, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(label)
    }
}

/// A small window that stays put while the owner reads or works elsewhere.
struct AndyDesktopFloating: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var desktop: AndyDesktop
    @State private var offset: CGSize = .zero
    @State private var settled: CGSize = .zero

    var body: some View {
        AndyDesktopScreen(place: .floating)
            .frame(width: 184)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(AndyEdge.light, lineWidth: 0.8))
            .shadow(color: .black.opacity(0.35), radius: 18, y: 8)
            .contentShape(Rectangle())
            .onTapGesture { store.panel = .desktop }
            .overlay(alignment: .topTrailing) {
                Button { desktop.pinned = false } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 24, height: 24)
                        .background(.black.opacity(0.55), in: Circle())
                        .padding(8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel("Close the small desktop")
            }
            .gesture(
                DragGesture(minimumDistance: 6, coordinateSpace: .global)
                    .onChanged { offset = CGSize(width: settled.width + $0.translation.width, height: settled.height + $0.translation.height) }
                    .onEnded { value in
                        let width = UIScreen.main.bounds.width, height = UIScreen.main.bounds.height
                        let left = settled.width + value.predictedEndTranslation.width < -(width - 184) / 2
                        let down = min(max(0, settled.height + value.predictedEndTranslation.height), height * 0.55)
                        withAnimation(AndyMotion.settle) { offset = CGSize(width: left ? -(width - 184 - 32) : 0, height: down) }
                        settled = offset
                    }
            )
            .andyKeepsDrag()
            .offset(offset)
            .accessibilityIdentifier("andy-desktop-floating")
    }
}

/// Full control: the owner drives, with the keys a phone does not have.
struct AndyDesktopControl: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var desktop: AndyDesktop
    @State private var typing = false
    @State private var zoom: CGFloat = 1

    private let keys: [(String, Int)] = [("esc", 0xff1b), ("tab", 0xff09)]

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            AndyVeil().opacity(0.55)
            GeometryReader { area in
                let wide = area.size.width > area.size.height
                VStack(spacing: 14) {
                    bar
                    Spacer(minLength: 0)
                    ScrollView([.horizontal, .vertical], showsIndicators: false) {
                        AndyDesktopScreen(place: .full)
                            .frame(width: screenWidth(area.size, wide: wide) * zoom)
                    }
                    .scrollDisabled(zoom <= 1)
                    .frame(width: screenWidth(area.size, wide: wide), height: screenWidth(area.size, wide: wide) / AndyDesktopScreen.ratio)
                    if !wide {
                        Text("Tap to click. Drag to move. Two fingers to scroll.")
                            .font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                    Spacer(minLength: 0)
                    controls
                }
                .frame(maxWidth: .infinity)
            }
        }
        .foregroundStyle(AndyTheme.text)
        .environment(\.colorScheme, .dark)
        .onAppear { desktop.drive(true) }
        .onDisappear { desktop.drive(false) }
        .background { AndyKeyCatcher(active: $typing, desktop: desktop).frame(width: 1, height: 1).opacity(0.01) }
    }

    private func screenWidth(_ size: CGSize, wide: Bool) -> CGFloat {
        wide ? min(size.width, max(200, size.height - 190) * AndyDesktopScreen.ratio) : size.width
    }

    private var bar: some View {
        HStack {
            AndyRoundButton(symbol: "xmark", label: "Close", identifier: "andy-desktop-close") { store.panel = nil }
            Spacer()
            HStack(spacing: 8) {
                Circle().fill(AndyTheme.healthy).frame(width: 8, height: 8)
                Text("You have control").font(.subheadline.weight(.semibold)).accessibilityIdentifier("andy-desktop-title")
            }
            .padding(.horizontal, 18)
            .frame(height: 46)
            .andyGlass(radius: 23)
            Spacer()
            Menu {
                Button("Reconnect", systemImage: "arrow.clockwise") { Task { await desktop.open(using: store, force: true) } }
                Button("Keep on screen", systemImage: "pip") {
                    desktop.pinned = true
                    store.panel = nil
                }
                Picker("Zoom", selection: $zoom) {
                    Text("Fit").tag(CGFloat(1))
                    Text("Twice as big").tag(CGFloat(2))
                    Text("Three times").tag(CGFloat(3))
                }
                if let url = store.desktopSession?.url { ShareLink("Share link", item: url) }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(AndyTheme.text)
                    .frame(width: 46, height: 46)
                    .andyGlass(radius: 23, interactive: true)
            }
            .accessibilityLabel("Desktop options")
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
    }

    private var controls: some View {
        VStack(spacing: 10) {
            HStack(spacing: 4) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 2) {
                        ForEach(keys, id: \.0) { name, symbol in keyButton(name) { desktop.key(symbol) } }
                        ForEach(["ctrl", "alt"], id: \.self) { name in
                            keyButton(name, on: desktop.modifiers.contains(name)) {
                                if desktop.modifiers.contains(name) { desktop.modifiers.remove(name) } else { desktop.modifiers.insert(name) }
                            }
                        }
                        symbolButton("arrow.left", "Left") { desktop.key(0xff51) }
                        symbolButton("arrow.up", "Up") { desktop.key(0xff52) }
                        symbolButton("arrow.down", "Down") { desktop.key(0xff54) }
                        symbolButton("arrow.right", "Right") { desktop.key(0xff53) }
                        symbolButton("doc.on.clipboard", "Paste") {
                            if let text = UIPasteboard.general.string { desktop.paste(text) }
                        }
                    }
                    .padding(.horizontal, 8)
                }
                Button { typing.toggle() } label: {
                    Image(systemName: typing ? "keyboard.chevron.compact.down" : "keyboard")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(typing ? AndyTheme.onPrimary : AndyTheme.text)
                        .frame(width: 52, height: 42)
                        .background(typing ? AndyTheme.primary : AndyTheme.raised, in: Capsule())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel(typing ? "Hide keyboard" : "Keyboard")
                .padding(.trailing, 6)
            }
            .clipShape(Capsule())
            .frame(height: 54)
            .andyGlass(radius: 27)

            Button {
                AndyHaptics.medium()
                handBack()
            } label: {
                HStack(spacing: 10) {
                    AndyOrb(size: 44, alive: false)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Hand back to Andy").font(.body.weight(.semibold))
                        Text("He picks up from what is on screen").font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.right").foregroundStyle(AndyTheme.muted)
                }
                .padding(.leading, 10)
                .padding(.trailing, 20)
                .frame(height: 66)
                .contentShape(Rectangle())
                .andyGlass(radius: 33, interactive: true)
            }
            .buttonStyle(AndyPress())
            .accessibilityIdentifier("andy-desktop-hand-back")
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    private func handBack() {
        let note = "I used the desktop myself. Take a fresh screenshot and carry on from what is there now."
        store.panel = nil
        guard let threadID = store.selectedThreadID else { return }
        if store.activeRun(in: threadID) != nil {
            Task { await store.steer(note, threadID: threadID) }
        } else {
            store.desktopThreads.insert(threadID)
            Task { await store.send(note) }
        }
    }

    private func keyButton(_ name: String, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(name)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(on ? AndyTheme.onPrimary : AndyTheme.text)
                .frame(minWidth: 46, minHeight: 42)
                .background { if on { Capsule().fill(AndyTheme.primary) } }
                .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func symbolButton(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).frame(width: 40, height: 42).contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(label)
    }
}

/// Takes keystrokes from the phone's keyboard and passes each one on.
private struct AndyKeyCatcher: UIViewRepresentable {
    @Binding var active: Bool
    let desktop: AndyDesktop

    func makeUIView(context: Context) -> Catcher {
        let view = Catcher()
        view.desktop = desktop
        view.onEnd = { active = false }
        return view
    }

    func updateUIView(_ view: Catcher, context: Context) {
        DispatchQueue.main.async {
            if active, !view.isFirstResponder { view.becomeFirstResponder() }
            if !active, view.isFirstResponder { view.resignFirstResponder() }
        }
    }

    final class Catcher: UIView, UIKeyInput {
        weak var desktop: AndyDesktop?
        var onEnd: (() -> Void)?
        var hasText: Bool { true }
        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        var smartQuotesType: UITextSmartQuotesType = .no
        var smartDashesType: UITextSmartDashesType = .no
        override var canBecomeFirstResponder: Bool { true }

        func insertText(_ text: String) {
            if text == "\n" { desktop?.key(0xff0d) } else { desktop?.type(text) }
        }

        func deleteBackward() { desktop?.key(0xff08) }

        override func resignFirstResponder() -> Bool {
            let done = super.resignFirstResponder()
            if done { DispatchQueue.main.async { [weak self] in self?.onEnd?() } }
            return done
        }
    }
}
