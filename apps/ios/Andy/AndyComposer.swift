import PhotosUI
import SwiftUI
import UIKit

/// The one place to talk to Andy: text, voice, photos and every tool. The plus
/// opens the tool belt in place, and while Andy works the same field steers him.
struct AndyComposer: View {
    @EnvironmentObject private var store: AndyStore
    @EnvironmentObject private var voice: AndyVoice
    @EnvironmentObject private var reader: AndyReader
    @ObservedObject var drafts: AndyDrafts
    let threadID: String?
    var placeholder = "Ask Andy"

    @State private var showBelt = false
    @State private var photos: [AndyAttachment] = []
    @State private var picked: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var showModels = false
    @State private var showLibrary = false
    @State private var showEffort = false
    @State private var allowingAll = false
    @State private var sending = false
    @FocusState private var typing: Bool

    private var text: Binding<String> {
        Binding(get: { drafts[threadID] }, set: { drafts[threadID] = $0 })
    }
    private var trimmed: String { drafts[threadID].trimmingCharacters(in: .whitespacesAndNewlines) }
    private var run: AndyRun? { threadID.flatMap { store.activeRun(in: $0) } }
    private var busy: Bool { run.map { $0.status != .waiting } ?? false }
    private var waiting: Bool { run?.status == .waiting }

    var body: some View {
        VStack(spacing: 9) {
            if let problem = store.lastError ?? voice.problem {
                notice(problem).transition(.andyRise)
            } else if store.offline || store.returned {
                AndyReconnecting(back: store.returned, retry: { store.retryConnectionNow() }) { store.dismissOffline() }
                    .transition(.andyRise)
            }
            if store.lastError == nil, voice.problem == nil, !store.offline, let line = store.planLine {
                AndyPlanLine(text: line) { store.sawPlanLine() }.transition(.opacity)
            }
            if let threadID, let next = store.queued[threadID] { queuedRow(next, threadID: threadID) }
            if store.capabilities.commands, drafts[threadID].hasPrefix("/") {
                AndySlashPalette(query: drafts[threadID], commands: store.commands, busy: busy) { completed, submit in
                    drafts[threadID] = completed
                    if submit { self.send() } else { typing = true }
                }
                .transition(.andyRise)
            }
            if showBelt { belt.transition(.andyRise) }
            if voice.active && voice.docked { AndyVoiceBar() } else { field }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .animation(AndyMotion.settle, value: showBelt)
        .animation(AndyMotion.settle, value: store.lastError ?? voice.problem)
        .animation(AndyMotion.settle, value: store.offline || store.returned)
        .animation(AndyMotion.quick, value: photos)
        .onChange(of: store.focusComposerToken) { _, _ in
            guard threadID == store.selectedThreadID else { return }
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(180))
                typing = true
            }
        }
        .onChange(of: typing) { _, now in if now { showBelt = false } }
        .onChange(of: picked) { _, items in take(items) }
        .photosPicker(isPresented: $showLibrary, selection: $picked, maxSelectionCount: 4, matching: .images)
        .sheet(isPresented: $showModels) { AndyModelPicker().environmentObject(store) }
        .sheet(isPresented: $showEffort) { AndyEffortSheet().environmentObject(store) }
        .fullScreenCover(isPresented: $showCamera) {
            AndyCamera { image in
                showCamera = false
                if let image { add(image) }
            }
            .ignoresSafeArea()
        }
    }

    // MARK: Field

    private var field: some View {
        VStack(spacing: 0) {
            if !photos.isEmpty { photoStrip }
            HStack(alignment: .bottom, spacing: 0) {
                Button {
                    AndyHaptics.light()
                    if !showBelt { typing = false }
                    showBelt.toggle()
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 21, weight: .regular))
                        .rotationEffect(.degrees(showBelt ? 45 : 0))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel(showBelt ? "Close tools" : "Tools")
                .accessibilityIdentifier("andy-tools")

                TextField(hint, text: text, axis: .vertical)
                    .font(.body)
                    .lineLimit(1...7)
                    .focused($typing)
                    .padding(.vertical, 11)
                    .accessibilityIdentifier("andy-composer")

                trailing
            }
            .padding(7)
        }
        .andyGlass(radius: 29)
    }

    private var hint: String {
        if busy { return store.capabilities.steer ? "Steer Andy" : "What next?" }
        if waiting { return "Reply, or decide above" }
        return placeholder
    }

    @ViewBuilder private var trailing: some View {
        let empty = trimmed.isEmpty && photos.isEmpty
        if busy || waiting {
            if empty {
                if busy { effortPill }
                if let run {
                    round("stop.fill", "Stop", identifier: "andy-stop", quiet: true) {
                        AndyHaptics.medium()
                        store.stop(runID: run.id)
                    }
                    .disabled(run.status == .stopping)
                }
                mic
            } else {
                if store.capabilities.steer {
                    round("text.append", "Send when he is done", identifier: "andy-queue", quiet: true) { queue() }
                }
                round(store.capabilities.steer ? "bolt.fill" : "text.append", store.capabilities.steer ? "Steer now" : "Send when he is done", identifier: "andy-send") { send() }
            }
        } else if empty {
            effortPill
            mic
        } else {
            round("arrow.up", "Send", identifier: "andy-send") { send() }
                .disabled(sending || photos.contains { $0.mediaID == nil && !$0.failed })
                .opacity(photos.contains { $0.mediaID == nil && !$0.failed } ? 0.45 : 1)
        }
    }

    /// How hard Andy works, one tap from changing it.
    private var effortPill: some View {
        AndyEffortPill(
            fixed: store.chosenEffort,
            level: run?.route?.level,
            deciding: run.map(store.isDeciding) ?? false,
            working: busy
        ) { showEffort = true }
    }

    private var mic: some View {
        Button {
            typing = false
            showBelt = false
            AndyHaptics.medium()
            Task { await voice.start(with: store) }
        } label: {
            Image(systemName: "mic")
                .font(.system(size: 20, weight: .regular))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel("Talk to Andy")
        .accessibilityIdentifier("andy-mic")
    }

    private func round(_ symbol: String, _ label: String, identifier: String, quiet: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: quiet ? 15 : 17, weight: .semibold))
                .foregroundStyle(quiet ? AndyTheme.text : AndyTheme.onPrimary)
                .frame(width: 44, height: 44)
                .background(quiet ? AndyTheme.raised : AndyTheme.primary, in: Circle())
                .padding(.leading, 4)
        }
        .buttonStyle(AndyPress())
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    private func send() {
        let message = trimmed
        let ready = photos.compactMap(\.mediaID)
        guard !message.isEmpty || !ready.isEmpty, !sending else { return }
        AndyHaptics.light()
        drafts[threadID] = ""
        showBelt = false
        if let threadID, busy || waiting, !store.capabilities.commands || !message.hasPrefix("/") {
            Task { await store.steer(message, threadID: threadID) }
            return
        }
        photos = []
        picked = []
        sending = true
        if threadID == nil { typing = false }
        Task {
            await store.send(message, attachments: ready)
            sending = false
        }
    }

    private func queue() {
        guard let threadID else { return }
        store.queueNext(trimmed, threadID: threadID)
        drafts[threadID] = ""
        AndyHaptics.light()
    }

    private func queuedRow(_ text: String, threadID: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "text.append").font(.footnote).foregroundStyle(AndyTheme.muted)
            Text("Next: \(text)").font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
            Spacer(minLength: 4)
            Button {
                let existing = drafts[threadID]
                drafts[threadID] = existing.isEmpty ? text : "\(existing)\n\(text)"
                store.queued[threadID] = nil
            } label: {
                Image(systemName: "xmark").font(.caption.weight(.medium)).foregroundStyle(AndyTheme.muted).frame(width: 34, height: 34).contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            .accessibilityLabel("Take it back")
        }
        .padding(.leading, 15)
        .padding(.trailing, 5)
        .andyGlass(radius: 18)
        .padding(.horizontal, 6)
        .accessibilityIdentifier("andy-queued")
    }

    private func notice(_ text: String) -> some View {
        HStack(spacing: 10) {
            Text(text).font(.footnote).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            if voice.needsSettings, store.lastError == nil, let url = URL(string: UIApplication.openSettingsURLString) {
                Link("Settings", destination: url).font(.footnote.weight(.semibold)).foregroundStyle(AndyTheme.text)
            }
            Button {
                store.clearError()
                voice.dismissProblem()
            } label: {
                Image(systemName: "xmark").font(.caption.weight(.medium)).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(AndyPress())
            .accessibilityLabel("Dismiss")
            .accessibilityIdentifier("andy-error-dismiss")
        }
        .padding(.leading, 16)
        .padding(.trailing, 2)
        .foregroundStyle(AndyTheme.danger)
        .andyGlass(radius: 22)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-error")
    }

    // MARK: Photos

    private var photoStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(photos) { photo in
                    Image(uiImage: photo.preview)
                        .resizable().scaledToFill()
                        .frame(width: 66, height: 66)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay {
                            if photo.failed {
                                Button { upload(photo) } label: {
                                    Image(systemName: "arrow.clockwise").foregroundStyle(.white).frame(width: 66, height: 66).background(.black.opacity(0.5), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                }
                                .buttonStyle(AndyPress())
                                .accessibilityLabel("Try the upload again")
                            } else if photo.mediaID == nil {
                                AndySpinner(tint: .white, size: 18)
                            }
                        }
                        .overlay(alignment: .topTrailing) {
                            Button { photos.removeAll { $0.id == photo.id } } label: {
                                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                                    .frame(width: 20, height: 20).background(.black.opacity(0.6), in: Circle()).padding(4)
                            }
                            .buttonStyle(AndyPress())
                            .accessibilityLabel("Remove photo")
                        }
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 12)
        }
    }

    private func take(_ items: [PhotosPickerItem]) {
        guard !items.isEmpty else { return }
        picked = []
        Task {
            for item in items {
                guard let data = try? await item.loadTransferable(type: Data.self) else { continue }
                // A photo from the camera is large enough to stop the whole app while it is made smaller.
                let image = await Task.detached(priority: .userInitiated) { UIImage(data: data)?.andyScaled(to: 2048) }.value
                if let image { add(image, ready: true) }
            }
        }
    }

    private func add(_ image: UIImage, ready: Bool = false) {
        guard photos.count < 4 else { return }
        let photo = AndyAttachment(id: UUID(), preview: ready ? image : image.andyScaled(to: 2048))
        photos.append(photo)
        upload(photo)
    }

    private func upload(_ photo: AndyAttachment) {
        if let index = photos.firstIndex(where: { $0.id == photo.id }) { photos[index].failed = false }
        Task {
            let preview = photo.preview
            let data = await Task.detached(priority: .userInitiated) { preview.jpegData(compressionQuality: 0.84) }.value
            let mediaID = data == nil ? nil : try? await store.uploadPhoto(data!)
            guard let index = photos.firstIndex(where: { $0.id == photo.id }) else { return }
            photos[index].mediaID = mediaID
            photos[index].failed = mediaID == nil
        }
    }

    // MARK: Tool belt

    private var belt: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                if store.capabilities.attachments && !busy {
                    if UIImagePickerController.isSourceTypeAvailable(.camera) || store.fixtureMode {
                        tile("camera", "Camera", "andy-tool-camera") { if !store.fixtureMode { showCamera = true } }
                    }
                    tile("photo", "Photos", "andy-tool-photos") { showLibrary = true }
                }
                if store.capabilities.desktop {
                    tile("display", "Desktop", "andy-tool-desktop") {
                        showBelt = false
                        store.openDesktop()
                    }
                }
                if store.capabilities.goals {
                    tile("target", "Goal", "andy-tool-goal") {
                        drafts[threadID] = "/goal "
                        typing = true
                    }
                }
            }
            VStack(spacing: 0) {
                if store.capabilities.models {
                    HStack(spacing: 12) {
                        Image(systemName: "cpu").frame(width: 24)
                        Text("Model").font(.callout.weight(.medium))
                        Spacer(minLength: 8)
                        Button { showModels = true } label: {
                            HStack(spacing: 6) {
                                Text(store.chosenModel.map(AndyFormat.model) ?? "Automatic").lineLimit(1).truncationMode(.middle)
                                Image(systemName: "chevron.right").font(.caption2)
                            }
                            .font(.footnote)
                            .foregroundStyle(AndyTheme.muted)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(AndyPress())
                        .accessibilityIdentifier("andy-tool-model")
                    }
                    .frame(minHeight: 52)
                    line
                }
                HStack(spacing: 12) {
                    Image(systemName: "gauge.with.dots.needle.67percent").frame(width: 24)
                    Text("Effort").font(.callout.weight(.medium))
                    Spacer(minLength: 8)
                    Button { showEffort = true } label: {
                        HStack(spacing: 6) {
                            Text(store.chosenEffort?.name ?? "Auto").foregroundStyle(store.chosenEffort?.tint ?? AndyTheme.muted)
                            Image(systemName: "chevron.right").font(.caption2)
                        }
                        .font(.footnote)
                        .foregroundStyle(AndyTheme.muted)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(AndyPress())
                    .accessibilityIdentifier("andy-tool-effort")
                }
                .frame(minHeight: 52)
                line
                Toggle(isOn: $reader.on) {
                    HStack(spacing: 12) {
                        Image(systemName: "speaker.wave.2").frame(width: 24)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Speak replies").font(.callout.weight(.medium))
                            Text("Andy reads new answers aloud").font(.caption).foregroundStyle(AndyTheme.muted)
                        }
                    }
                }
                .tint(AndyTheme.toggle)
                .frame(minHeight: 60)
                .accessibilityIdentifier("andy-tool-speak")
                if store.capabilities.fullAccess {
                    line
                    Toggle(isOn: Binding(get: { store.fullAccess }, set: { if $0 { allowingAll = true } else { store.setFullAccess(false) } })) {
                        HStack(spacing: 12) {
                            Image(systemName: "bolt").frame(width: 24)
                            VStack(alignment: .leading, spacing: 1) {
                                Text("Full access").font(.callout.weight(.medium))
                                Text("Andy acts without stopping to ask").font(.caption).foregroundStyle(AndyTheme.muted)
                            }
                        }
                    }
                    .tint(AndyTheme.toggle)
                    .frame(minHeight: 60)
                    .accessibilityIdentifier("andy-tool-full-access")
                    .confirmationDialog("Let Andy act without asking?", isPresented: $allowingAll, titleVisibility: .visible) {
                        Button("Turn on full access") { store.setFullAccess(true) }
                    } message: {
                        Text("In this chat he will make changes without stopping for your yes.")
                    }
                }
            }
            .padding(.horizontal, 6)
            if store.capabilities.commands {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 7) {
                        command("ticket", "Tickets", "/tickets")
                        command("shippingbox", "Deploy", "/deploy")
                        command("arrow.clockwise", "Retry", "/retry")
                        command("arrow.triangle.branch", "Fork", "/fork")
                        chip("chevron.left.forwardslash.chevron.right", "All") {
                            drafts[threadID] = "/"
                            typing = true
                        }
                        .accessibilityIdentifier("andy-slash-button")
                    }
                }
            }
        }
        .padding(14)
        .andyGlass(radius: 32)
        .task { await store.loadModels() }
    }

    private var line: some View { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }

    private func tile(_ symbol: String, _ name: String, _ identifier: String, action: @escaping () -> Void) -> some View {
        Button {
            AndyHaptics.light()
            action()
        } label: {
            VStack(spacing: 9) {
                Image(systemName: symbol).font(.system(size: 21, weight: .regular)).frame(height: 24)
                Text(name).font(.caption)
            }
            .frame(maxWidth: .infinity, minHeight: 78)
            .background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .accessibilityIdentifier(identifier)
    }

    private func command(_ symbol: String, _ name: String, _ command: String) -> some View {
        chip(symbol, name) {
            showBelt = false
            Task { await store.send(command) }
        }
        .disabled(busy && command != "/fork")
        .opacity(busy && command != "/fork" ? 0.4 : 1)
    }

    private func chip(_ symbol: String, _ name: String, action: @escaping () -> Void) -> some View {
        Button {
            AndyHaptics.light()
            action()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol).font(.caption)
                Text(name).font(.footnote)
            }
            .padding(.horizontal, 13)
            .frame(minHeight: 38)
            .background(AndyTheme.raised, in: Capsule())
        }
        .buttonStyle(AndyPress())
    }
}

private extension UIImage {
    func andyScaled(to side: CGFloat) -> UIImage {
        let longest = max(size.width, size.height) * scale
        let ratio = min(1, side / max(1, longest))
        let target = CGSize(width: size.width * scale * ratio, height: size.height * scale * ratio)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in draw(in: CGRect(origin: .zero, size: target)) }
    }
}

private struct AndyCamera: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let controller = UIImagePickerController()
        controller.sourceType = .camera
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// Andy is out of reach. It says so quietly, and says when he is back.
private struct AndyReconnecting: View {
    let back: Bool
    let retry: () -> Void
    let hide: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                if back {
                    Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(AndyTheme.healthy).transition(.scale(scale: 0.2).combined(with: .opacity))
                } else {
                    AndySpinner(size: 15).transition(.opacity)
                }
            }
            .frame(width: 16, height: 16)
            Text(back ? "Andy is back" : "Reconnecting to Andy").font(.footnote).foregroundStyle(AndyTheme.muted).id(back).transition(.blurReplace)
            if back {
                Color.clear.frame(width: 4, height: 44)
            } else {
                Button("Retry", action: retry)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(AndyTheme.accent)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .buttonStyle(AndyPress())
                    .accessibilityIdentifier("andy-offline-retry")
                Button(action: hide) {
                    Image(systemName: "xmark").font(.caption.weight(.medium)).foregroundStyle(AndyTheme.muted).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel("Dismiss")
                .accessibilityIdentifier("andy-offline-dismiss")
            }
        }
        .padding(.leading, 16)
        .andyGlass(radius: 22)
        .animation(AndyMotion.settle, value: back)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-offline")
    }
}

/// Commands that match what has been typed after a slash.
struct AndySlashPalette: View {
    private static let busyAllowed: Set<String> = ["stop", "nudge", "branch", "fork"]
    let query: String
    let commands: [AndySlashCommand]
    var busy = false
    let pick: (String, Bool) -> Void

    private var head: String {
        String(query.dropFirst().prefix { $0 != " " }).lowercased()
    }
    private var rest: String? {
        guard let space = query.firstIndex(of: " ") else { return nil }
        return String(query[query.index(after: space)...]).lowercased()
    }

    private var matches: [AndySlashCommand] {
        if rest != nil { return commands.filter { $0.name == head } }
        if head.isEmpty { return commands }
        return commands.filter { $0.name.hasPrefix(head) } + commands.filter { !$0.name.hasPrefix(head) && $0.name.contains(head) }
    }

    var body: some View {
        if !matches.isEmpty {
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(matches) { command in
                        let dimmed = busy && !Self.busyAllowed.contains(command.name)
                        Button {
                            AndyHaptics.light()
                            if command.argHint.isEmpty || (command.argHint.contains("optional") && rest == nil && head == command.name) {
                                pick("/\(command.name)", true)
                            } else if rest == nil {
                                pick("/\(command.name) ", false)
                            }
                        } label: {
                            HStack(spacing: 13) {
                                Image(systemName: command.icon).font(.callout).foregroundStyle(AndyTheme.muted).frame(width: 24)
                                VStack(alignment: .leading, spacing: 1) {
                                    HStack(spacing: 6) {
                                        Text(command.name.capitalized).font(.callout.weight(.medium))
                                        if !command.argHint.isEmpty {
                                            Text(command.argHint)
                                                .font(.caption2.weight(.medium))
                                                .foregroundStyle(AndyTheme.muted)
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 2)
                                                .background(AndyTheme.raised, in: Capsule())
                                        }
                                    }
                                    Text(command.description).font(.caption).foregroundStyle(AndyTheme.muted).lineLimit(rest == nil ? 1 : 3)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.vertical, 8)
                            .opacity(dimmed ? 0.55 : 1)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(AndyPress())
                        .accessibilityIdentifier("andy-slash-\(command.name)")
                        if let rest, !command.choices.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 7) {
                                    ForEach(command.choices.filter { rest.isEmpty || $0.lowercased().contains(rest) }, id: \.self) { choice in
                                        Button(AndyFormat.model(choice)) { pick("/\(command.name) \(choice)", true) }
                                            .buttonStyle(AndyPill(solid: false))
                                    }
                                }
                            }
                            .padding(.bottom, 8)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: CGFloat(min(5, matches.count)) * 54 + (rest != nil ? 62 : 16))
            .andyGlass(radius: 26)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("andy-slash-palette")
        }
    }
}
