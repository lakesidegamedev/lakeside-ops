import Foundation
import LakesideCore
import SwiftUI

/// The Workboard: every decision in one place, where each one was shown, who decided it, and threads shared with other people.
struct AndyBoard: Equatable {
    struct Person: Equatable, Identifiable {
        let id: String
        let name: String
        let picture: URL?
    }

    struct Place: Equatable {
        /// Whose app shows it. Nil is the Discord post.
        let person: String?
        let seen: Bool
        let label: String
        let link: URL?
    }

    struct Decision: Equatable, Identifiable {
        var approval: AndyApproval
        let places: [Place]
        let by: Person?
        let onDiscord: Bool
        let decidedAt: Date?
        let shared: [String]
        let mine: Bool
        /// Why Andy could go ahead by himself, and what to say to take it back.
        let why: String
        let undo: String
        /// Where the work behind an answer goes on.
        let job: String?

        var id: String { approval.id }
        var open: Bool { approval.status == .pending }
        /// From one of the reader's own chats, so it cannot be shared.
        var own: Bool { id.hasPrefix("ask_") }
    }

    struct Shared: Equatable, Identifiable {
        let id: String
        let title: String
        let members: [String]
        let createdBy: String
        let updatedAt: Date
        let working: Bool
        let unread: Bool
        let author: String?
        let last: String
    }

    struct Post: Equatable, Identifiable {
        let id: String
        let author: String
        let text: String
        let at: Date
    }

    let me: String
    let people: [Person]
    var decisions: [Decision]
    let threads: [Shared]

    var owner: Bool { me == "owner" }
    var others: [Person] { people.filter { $0.id != me } }

    init?(_ value: JSONValue) {
        guard !value["me"].string.isEmpty else { return nil }
        me = value["me"].string
        people = value["people"].array.compactMap(Self.person)
        decisions = value["decisions"].array.compactMap(Self.decision)
        threads = value["threads"].array.compactMap(Self.shared)
    }

    func person(_ id: String) -> Person? { people.first { $0.id == id } }

    func name(_ id: String) -> String {
        if id == me { return "You" }
        if id == "andy" { return "Andy" }
        return person(id)?.name ?? "Someone who left"
    }

    /// "Approved by Morgan on Discord"
    func outcome(_ item: Decision) -> String {
        let word = !item.approval.answer.isEmpty ? "\u{201C}\(item.approval.answer)\u{201D}" : item.approval.question ? "Answered" : item.approval.status == .approved ? "Approved" : "Rejected"
        guard let by = item.by else { return word }
        return "\(word) by \(by.id == me ? "you" : by.name) \(item.onDiscord ? "on Discord" : "in the app")"
    }

    private static func web(_ value: JSONValue) -> URL? {
        guard let url = URL(string: value.string), url.scheme == "https" else { return nil }
        return url
    }

    private static func person(_ value: JSONValue) -> Person? {
        guard !value["id"].string.isEmpty else { return nil }
        return Person(id: value["id"].string, name: value["name"].string, picture: web(value["avatarUrl"]))
    }

    private static func decision(_ value: JSONValue) -> Decision? {
        guard let approval = AndyWire.approval(value) else { return nil }
        let by = value["decidedBy"]
        return Decision(
            approval: approval,
            places: value["places"].array.map { place in
                let app = place["kind"].string == "app"
                return Place(person: app ? place["person"].string : nil, seen: place["seen"].bool, label: place["label"].string, link: app ? nil : web(place["url"]))
            },
            by: by["name"].string.isEmpty ? nil : Person(id: by["person"].string, name: by["name"].string, picture: web(by["avatarUrl"])),
            onDiscord: by["where"].string == "discord",
            decidedAt: AndyWire.date(value["decidedAt"]),
            shared: value["sharedWith"].array.map(\.string),
            mine: value["canDecide"].bool,
            why: value["why"].string,
            undo: value["undo"].string,
            job: value["jobThreadId"].string.isEmpty ? nil : value["jobThreadId"].string
        )
    }

    static func shared(_ value: JSONValue) -> Shared? {
        guard !value["id"].string.isEmpty else { return nil }
        let last = value["last"]
        return Shared(
            id: value["id"].string, title: value["title"].string, members: value["members"].array.map(\.string), createdBy: value["createdBy"].string,
            updatedAt: AndyWire.date(value["updatedAt"]) ?? Date(), working: value["working"].bool, unread: value["unread"].bool,
            author: last["author"].string.isEmpty ? nil : last["author"].string, last: last["text"].string
        )
    }
}

/// One shared thread with what was said in it.
struct AndySharedThread: Equatable {
    let thread: AndyBoard.Shared
    let posts: [AndyBoard.Post]

    init?(_ value: JSONValue) {
        guard let thread = AndyBoard.shared(value["thread"]) else { return nil }
        self.thread = thread
        posts = value["posts"].array.map {
            AndyBoard.Post(id: $0["id"].string, author: $0["author"].string, text: $0["text"].string, at: AndyWire.date($0["at"]) ?? Date())
        }
    }
}

// MARK: - Faces

/// Someone's picture, or their first letter while there is none.
struct AndyPersonFace: View {
    let name: String
    let picture: URL?
    var size: CGFloat = 24

    var body: some View {
        ZStack {
            Circle().fill(AndyTheme.raised)
            Text(name.first.map { String($0).uppercased() } ?? "?").font(.system(size: size * 0.44, weight: .semibold)).foregroundStyle(AndyTheme.text)
            if let picture {
                AndyCachedImageView(url: picture) { image, _ in
                    if let image { Image(uiImage: image).resizable().scaledToFill() }
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay(Circle().strokeBorder(AndyTheme.border, lineWidth: 0.7))
    }
}

struct AndyPersonFaces: View {
    let board: AndyBoard
    let ids: [String]
    var faint: Set<String> = []
    var size: CGFloat = 24

    var body: some View {
        HStack(spacing: -size * 0.26) {
            ForEach(ids.prefix(6), id: \.self) { id in
                AndyPersonFace(name: board.person(id)?.name ?? "?", picture: board.person(id)?.picture, size: size).opacity(faint.contains(id) ? 0.45 : 1)
            }
            if ids.count > 6 { Text("+\(ids.count - 6)").font(.caption).foregroundStyle(AndyTheme.muted).padding(.leading, size * 0.4) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ids.map { board.name($0) + (faint.contains($0) ? ", not opened yet" : "") }.joined(separator: "; "))
    }
}

/// Whose apps show a decision and the Discord post behind it. The same line sits under the decision wherever it is drawn.
struct AndyShownIn: View {
    let board: AndyBoard
    let item: AndyBoard.Decision
    @Environment(\.openURL) private var openURL

    var body: some View {
        HStack(spacing: 9) {
            Text("Shown in").font(.footnote).foregroundStyle(AndyTheme.muted)
            AndyPersonFaces(board: board, ids: item.places.compactMap(\.person), faint: Set(item.places.filter { !$0.seen }.compactMap(\.person)))
            if let post = item.places.first(where: { $0.person == nil }) {
                Button { if let link = post.link { openURL(link) } } label: {
                    HStack(spacing: 5) {
                        Image("logo-discord").resizable().scaledToFit().frame(width: 13, height: 13).foregroundStyle(AndyDiscordBadge.tint)
                        Text(post.label).font(.footnote).foregroundStyle(AndyTheme.muted)
                    }
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(AndyPress())
                .accessibilityLabel("Open the Discord post in \(post.label)")
                .accessibilityIdentifier("andy-place-discord")
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-places")
    }
}

// MARK: - The page

/// Given its board instead of watching the store, so a reply being written elsewhere never redraws it.
struct AndyBoardPage: View, Equatable {
    let board: AndyBoard?
    let missing: Bool
    /// Held for its actions only.
    let store: AndyStore
    @State private var opened: Opened?

    static func == (left: AndyBoardPage, right: AndyBoardPage) -> Bool { left.board == right.board && left.missing == right.missing }

    private enum Opened: Identifiable {
        case thread(String), new(AndyBoard.Decision?), share(AndyBoard.Decision)

        var id: String {
            switch self {
            case .thread(let id): return id
            case .new(let item): return "new" + (item?.id ?? "")
            case .share(let item): return "share" + item.id
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let board {
                let open = board.decisions.filter(\.open)
                let done = board.decisions.filter { !$0.open }
                title("Waiting for a decision")
                if open.isEmpty { quiet("Nothing is waiting.") }
                ForEach(open) { item in
                    VStack(alignment: .leading, spacing: 9) {
                        if item.mine { AndyApprovalCard(approval: item.approval).environmentObject(store) } else { watched(item, board) }
                        if !item.own {
                            HStack(spacing: 9) {
                                if board.owner { Button("Who can see it") { opened = .share(item) }.accessibilityIdentifier("andy-board-share") }
                                Button("Talk about it") { opened = .new(item) }.accessibilityIdentifier("andy-board-talk")
                            }
                            .buttonStyle(AndyPill(solid: false))
                        }
                    }
                }
                HStack {
                    title("Shared threads")
                    Spacer()
                    Button("New") { opened = .new(nil) }.buttonStyle(AndyPill(solid: false)).accessibilityIdentifier("andy-board-new")
                }
                if board.threads.isEmpty { quiet("Start one to talk with other people, and with Andy.") }
                ForEach(board.threads) { row($0, board) }
                if !done.isEmpty {
                    title("Decided this week")
                    ForEach(done) { settled($0, board) }
                }
            } else {
                quiet(missing ? "The Workboard is not ready on the server yet." : "Loading…")
            }
        }
        .sheet(item: $opened) { which in
            Group {
                switch which {
                case .thread(let id): AndySharedView(id: id)
                case .new(let item): AndyPeopleSheet(about: item, sharing: false) { opened = .thread($0) }
                case .share(let item): AndyPeopleSheet(about: item, sharing: true) { _ in }
                }
            }
            .environmentObject(store)
            .foregroundStyle(AndyTheme.text)
            .presentationBackground(AndyTheme.background)
            .presentationCornerRadius(34)
            .presentationDragIndicator(.visible)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-board")
    }

    /// Someone else's decision that was shared with this person.
    private func watched(_ item: AndyBoard.Decision, _ board: AndyBoard) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(item.approval.smart.headline).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            if !item.approval.summary.isEmpty {
                Text(item.approval.summary).font(.subheadline).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
            }
            Text("\(board.name("owner")) decides this one.").font(.footnote).foregroundStyle(AndyTheme.muted)
            AndyShownIn(board: board, item: item)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 28)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-watched-\(item.id)")
    }

    private func title(_ words: String) -> some View {
        Text(words).font(.headline).padding(.top, 10).accessibilityAddTraits(.isHeader)
    }

    private func quiet(_ words: String) -> some View { Text(words).font(.subheadline).foregroundStyle(AndyTheme.muted) }

    private func row(_ thread: AndyBoard.Shared, _ board: AndyBoard) -> some View {
        Button {
            AndyHaptics.light()
            opened = .thread(thread.id)
        } label: {
            HStack(spacing: 12) {
                AndyPersonFaces(board: board, ids: Array(thread.members.prefix(4)), size: 28)
                VStack(alignment: .leading, spacing: 3) {
                    Text(thread.title).font(.callout.weight(.semibold)).lineLimit(1)
                    Text(thread.working ? "Andy is answering…" : thread.author.map { "\(board.name($0)): \(thread.last)" } ?? "No messages yet")
                        .font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
                }
                Spacer(minLength: 6)
                if thread.unread { AndyNewDot() }
                Text(AndyFormat.stamp(thread.updatedAt)).font(.caption).foregroundStyle(AndyTheme.muted)
            }
            .padding(.horizontal, 15)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
            .andyCard(radius: 24)
        }
        .buttonStyle(AndyPress(depth: 0.98, opens: true))
        .accessibilityIdentifier("andy-shared-\(thread.id)")
    }

    private func settled(_ item: AndyBoard.Decision, _ board: AndyBoard) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: item.approval.status == .approved ? "checkmark" : "xmark").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(item.approval.status.color).frame(width: 16)
                Text(item.approval.smart.headline).font(.callout.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                if let by = item.by { AndyPersonFace(name: by.name, picture: by.picture, size: 20) }
                Text(board.outcome(item) + (item.decidedAt.map { ", " + AndyFormat.stamp($0) } ?? "")).font(.footnote).foregroundStyle(AndyTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !item.why.isEmpty {
                Text(item.why + (item.undo.isEmpty ? "" : " To take it back, " + item.undo.prefix(1).lowercased() + item.undo.dropFirst()))
                    .font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
            }
            AndyShownIn(board: board, item: item)
            if board.owner {
                Button("Add a note") { store.addNote(to: item) }
                    .font(.footnote.weight(.medium)).foregroundStyle(AndyTheme.text).buttonStyle(AndyPress()).frame(minHeight: 32)
                    .accessibilityIdentifier("andy-decided-note-\(item.id)")
            }
        }
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 24)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-decided-\(item.id)")
    }
}

/// Picks people: who may see a decision, or who is in a new shared thread.
private struct AndyPeopleSheet: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss
    let about: AndyBoard.Decision?
    let sharing: Bool
    let started: (String) -> Void
    @State private var title = ""
    @State private var words = ""
    @State private var picked: Set<String> = []
    @State private var problem: String?
    @State private var busy = false
    @State private var key = UUID().uuidString

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                AndySheetHeader(title: sharing ? "Who can see it" : "New shared thread")
                if !sharing {
                    TextField("What is it about?", text: $title).modifier(AndyEntry()).accessibilityIdentifier("andy-shared-title")
                    TextField("First message", text: $words, axis: .vertical).lineLimit(2...5).modifier(AndyEntry()).accessibilityIdentifier("andy-shared-first")
                }
                if store.board?.others.isEmpty != false {
                    Text("Nobody else is connected yet.").font(.subheadline).foregroundStyle(AndyTheme.muted)
                }
                ForEach(store.board?.others ?? []) { person in
                    Button {
                        if picked.contains(person.id) { picked.remove(person.id) } else { picked.insert(person.id) }
                    } label: {
                        HStack(spacing: 12) {
                            AndyPersonFace(name: person.name, picture: person.picture, size: 34)
                            Text(person.name).font(.callout)
                            Spacer()
                            Image(systemName: picked.contains(person.id) ? "checkmark.circle.fill" : "circle").font(.system(size: 20))
                                .foregroundStyle(picked.contains(person.id) ? AndyTheme.accent : AndyTheme.muted)
                        }
                        .frame(minHeight: 46)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(AndyPress())
                    .accessibilityAddTraits(picked.contains(person.id) ? .isSelected : [])
                    .accessibilityIdentifier("andy-pick-\(person.id)")
                }
                if let problem { Text(problem).font(.footnote).foregroundStyle(AndyTheme.danger) }
                Button(sharing ? "Save" : "Start") { save() }
                    .buttonStyle(AndyPill(wide: true))
                    .disabled(busy || !sharing && (picked.isEmpty || title.trimmingCharacters(in: .whitespaces).isEmpty))
                    .accessibilityIdentifier("andy-people-done")
            }
            .padding(16)
        }
        .onAppear {
            picked = Set(about?.shared ?? [])
            if let about { title = String(about.approval.smart.headline.prefix(120)) }
        }
    }

    private func save() {
        busy = true
        problem = nil
        Task { @MainActor in
            defer { busy = false }
            do {
                if sharing, let about {
                    try await store.share(about.id, with: picked.sorted())
                    dismiss()
                } else {
                    started(try await store.startShared(title: title, words: words, people: picked.sorted(), about: about?.id, key: key))
                }
            } catch { problem = (error as? AndyAPIError)?.message ?? "That did not work. Try again." }
        }
    }
}

struct AndyEntry: ViewModifier {
    func body(content: Content) -> some View {
        content.padding(.horizontal, 15).padding(.vertical, 12).background(AndyTheme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// One shared thread. It looks for news while it is open.
struct AndySharedView: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var shown: AndySharedThread?
    @State private var words = ""
    @State private var problem: String?
    @State private var busy = false
    @State private var key = UUID().uuidString
    @State private var leaving = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(shown?.thread.title ?? "").font(.title3.weight(.semibold)).lineLimit(2)
                Spacer(minLength: 8)
                if let board = store.board, let shown { AndyPersonFaces(board: board, ids: shown.thread.members, size: 26) }
                Menu {
                    ForEach(outside) { person in Button("Add \(person.name)") { act { try await store.addPeople([person.id], to: id) } } }
                    Button(ends ? "Delete for everyone" : "Leave", role: .destructive) { leaving = true }
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 16, weight: .medium)).frame(width: 40, height: 40).contentShape(Rectangle())
                }
                .accessibilityLabel("Thread options")
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let board = store.board { ForEach(shown?.posts ?? []) { post($0, board) } }
                    if shown?.thread.working == true { Text("Andy is answering…").font(.footnote).foregroundStyle(AndyTheme.muted) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            VStack(alignment: .leading, spacing: 9) {
                if let problem { Text(problem).font(.footnote).foregroundStyle(AndyTheme.danger) }
                TextField("Write to everyone here", text: $words, axis: .vertical).lineLimit(1...5).modifier(AndyEntry()).accessibilityIdentifier("andy-shared-words")
                HStack(spacing: 9) {
                    if store.board?.owner == true {
                        Button("Send and ask Andy") { send(asking: true) }.buttonStyle(AndyPill(solid: false, wide: true)).accessibilityIdentifier("andy-shared-ask")
                    }
                    Button("Send") { send(asking: false) }.buttonStyle(AndyPill(wide: true)).accessibilityIdentifier("andy-shared-send")
                }
                .disabled(busy || words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(16)
        }
        .confirmationDialog(ends ? "Delete this thread for everyone?" : "Leave this thread?", isPresented: $leaving, titleVisibility: .visible) {
            Button(ends ? "Delete" : "Leave", role: .destructive) {
                Task { @MainActor in
                    do { try await store.leaveShared(id); dismiss() } catch { problem = (error as? AndyAPIError)?.message ?? "That did not work. Try again." }
                }
            }
        }
        .task {
            while !Task.isCancelled {
                if !busy, let fresh = await store.sharedThread(id), fresh != shown { shown = fresh }
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }

    private var ends: Bool { store.board?.owner == true || shown?.thread.createdBy == store.board?.me }
    private var outside: [AndyBoard.Person] { store.board?.others.filter { shown?.thread.members.contains($0.id) == false } ?? [] }

    private func post(_ post: AndyBoard.Post, _ board: AndyBoard) -> some View {
        HStack(alignment: .top, spacing: 11) {
            if post.author == "andy" { AndyOrb(size: 30, energy: 0.05) } else { AndyPersonFace(name: board.person(post.author)?.name ?? "?", picture: board.person(post.author)?.picture, size: 30) }
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    Text(board.name(post.author)).font(.footnote.weight(.semibold))
                    Text(AndyFormat.stamp(post.at)).font(.caption).foregroundStyle(AndyTheme.muted)
                }
                if post.author == "andy" { AndyReplyText(text: post.text, streaming: false, names: [], onChoose: nil) } else { Text(post.text).font(.body).textSelection(.enabled) }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("andy-post-\(post.id)")
    }

    private func send(asking: Bool) {
        let text = words.trimmingCharacters(in: .whitespacesAndNewlines), now = key
        act {
            let fresh = try await store.post(text, to: id, asking: asking, key: now)
            words = ""
            key = UUID().uuidString
            return fresh
        }
    }

    private func act(_ work: @escaping @MainActor () async throws -> AndySharedThread?) {
        guard !busy else { return }
        busy = true
        problem = nil
        Task { @MainActor in
            do { if let fresh = try await work() { shown = fresh } } catch { problem = (error as? AndyAPIError)?.message ?? "That did not send. Try again." }
            busy = false
        }
    }
}

/// What someone other than the owner gets: the Workboard, and a way out.
struct AndyBoardOnly: View {
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Workboard").font(.system(size: 28, weight: .regular)).tracking(-0.8)
                AndyBoardPage(board: store.board, missing: store.boardMissing, store: store).equatable()
                Button("Disconnect this iPhone") { Task { await store.disconnect() } }.buttonStyle(AndyPill(solid: false)).padding(.top, 20)
            }
            .padding(16)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await store.loadBoard() }
        .task {
            while !Task.isCancelled {
                await store.loadBoard()
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }
}
