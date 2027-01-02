import LakesideCore
import SafariServices
import SwiftUI

/// Someone or something from the game that a reply mentions.
struct AndyName: Identifiable, Equatable {
    enum Kind: String { case player, politician, company, party, country }

    struct Discord: Equatable {
        let id: String
        let name: String?
        let image: URL?

        var url: URL? { URL(string: "https://discord.com/users/\(id)") }
    }

    let kind: Kind
    let key: String
    let name: String
    /// The words the owner typed for it, where they differ from the name.
    var typed: String? = nil
    var image: URL? = nil
    var url: URL? = nil
    var color: Color? = nil
    var country: String? = nil
    var countryName: String? = nil
    var flag: URL? = nil
    var state: String? = nil
    var party: String? = nil
    var office: String? = nil
    var banned = false
    var ticker: String? = nil
    var price: Double? = nil
    var head: String? = nil
    var discord: Discord? = nil

    var id: String { "\(kind.rawValue)/\(key)" }
    var link: URL? { URL(string: "andy-name://\(id)") }
    var round: Bool { kind == .player || kind == .politician }

    var initials: String {
        let words = name.split(separator: " ").filter { $0.first?.isLetter == true }
        guard let first = words.first else { return "?" }
        let last = words.count > 1 && round ? String(words[words.count - 1].prefix(1)) : ""
        return (first.prefix(1) + last).uppercased()
    }

    /// The flag as text, for when the picture has not loaded.
    static func emoji(_ code: String?) -> String? {
        guard let code else { return nil }
        let iso = ["UK": "GB", "UKR": "UA", "BLR": "BY"][code] ?? code
        guard iso.count == 2 else { return nil }
        let scalars = iso.uppercased().unicodeScalars.compactMap { UnicodeScalar(127_397 + $0.value) }
        return scalars.count == 2 ? String(String.UnicodeScalarView(scalars)) : nil
    }
}

extension AndyWire {
    private static func web(_ value: JSONValue) -> URL? {
        guard let raw = nonempty(value), raw.hasPrefix("https://"), let url = URL(string: raw), url.host != nil else { return nil }
        return url
    }

    static func color(_ value: JSONValue) -> Color? {
        guard let raw = nonempty(value), raw.hasPrefix("#"), raw.count == 7, let number = UInt32(raw.dropFirst(), radix: 16) else { return nil }
        return AndyTheme.adaptive(number, number)
    }

    static func name(_ value: JSONValue) -> AndyName? {
        guard let kind = AndyName.Kind(rawValue: value["kind"].string), let key = nonempty(value["id"]), let name = nonempty(value["name"]) else { return nil }
        var out = AndyName(kind: kind, key: key, name: name)
        out.typed = nonempty(value["as"])
        out.image = web(value["image"])
        out.url = web(value["url"])
        out.color = color(value["color"])
        out.country = nonempty(value["country"]) ?? (kind == .country ? key : nil)
        out.countryName = nonempty(value["countryName"])
        out.flag = web(value["flag"]) ?? (kind == .country ? out.image : nil)
        out.state = nonempty(value["state"])
        out.party = nonempty(value["party"])
        out.office = nonempty(value["office"])
        out.banned = value["banned"].bool
        out.ticker = nonempty(value["ticker"])
        if case .number(let price) = value["price"], price.isFinite { out.price = price }
        out.head = nonempty(value["head"])
        if let id = nonempty(value["discord"]["id"]), id.allSatisfy(\.isNumber) {
            out.discord = .init(id: id, name: nonempty(value["discord"]["name"]), image: web(value["discord"]["image"]))
        }
        return out
    }

    static func names(_ value: JSONValue) -> [AndyName] { value["names"].array.compactMap(name) }
}

/// Small pictures, loaded once and kept while the app is open.
@MainActor
final class AndyFaces: ObservableObject {
    static let shared = AndyFaces()
    private static let maxPictures = 80
    private static let maxDrawn = 160
    @Published private var pictures: [URL: UIImage] = [:]
    private var pictureOrder: [URL] = []
    private var asked: Set<URL> = []
    private var drawn: [String: UIImage] = [:]
    private var drawnOrder: [String] = []

    func clear() {
        pictures.removeAll()
        pictureOrder.removeAll()
        asked.removeAll()
        drawn.removeAll()
        drawnOrder.removeAll()
    }

    private func storePicture(_ image: UIImage, for url: URL) {
        if pictures[url] == nil {
            pictureOrder.append(url)
            while pictureOrder.count > Self.maxPictures {
                let oldest = pictureOrder.removeFirst()
                pictures.removeValue(forKey: oldest)
                asked.remove(oldest)
            }
        }
        pictures[url] = image
    }

    private func storeDrawn(_ image: UIImage, for key: String) {
        if drawn[key] == nil {
            drawnOrder.append(key)
            while drawnOrder.count > Self.maxDrawn {
                let oldest = drawnOrder.removeFirst()
                drawn.removeValue(forKey: oldest)
            }
        }
        drawn[key] = image
    }

    func picture(_ url: URL?) -> UIImage? {
        guard let url else { return nil }
        if let found = pictures[url] { return found }
        if asked.insert(url).inserted, !AndyMotion.frozen {
            Task { [weak self] in
                guard let (data, response) = try? await URLSession.shared.data(from: url), (response as? HTTPURLResponse)?.statusCode == 200,
                      data.count < 6_000_000, let image = await Self.thumbnail(data) else { return }
                self?.storePicture(image, for: url)
            }
        }
        return nil
    }

    private nonisolated static func thumbnail(_ data: Data) async -> UIImage? {
        guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let ratio = min(1, 240 / max(image.size.width, image.size.height))
        return await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * ratio, height: image.size.height * ratio))
    }

    /// The picture that sits inside a line of text, already cut to shape.
    func inline(_ name: AndyName, height: CGFloat) -> UIImage {
        let photo = picture(name.image)
        let key = "\(name.id)-\(Int(height))-\(photo != nil)"
        if let found = drawn[key] { return found }
        let flat = name.kind == .country
        let size = CGSize(width: flat ? height * 1.42 : height, height: height)
        let image = UIGraphicsImageRenderer(size: size).image { context in
            let box = CGRect(origin: .zero, size: size)
            UIBezierPath(roundedRect: box, cornerRadius: name.round ? height / 2 : height * 0.22).addClip()
            if let photo {
                if name.kind == .company { UIColor.white.setFill(); context.fill(box) }
                let scale = name.kind == .company
                    ? min(box.width / photo.size.width, box.height / photo.size.height)
                    : max(box.width / photo.size.width, box.height / photo.size.height)
                let fit = CGSize(width: photo.size.width * scale, height: photo.size.height * scale)
                // Portraits keep the face, which sits near the top.
                let top = name.round ? min(0, (box.height - fit.height) * 0.2) : (box.height - fit.height) / 2
                photo.draw(in: CGRect(x: (box.width - fit.width) / 2, y: top, width: fit.width, height: fit.height))
                return
            }
            let emoji = flat ? AndyName.emoji(name.country) : nil
            if emoji == nil { UIColor(name.color ?? AndyTheme.series[abs(name.key.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) % 9973 }) % AndyTheme.series.count]).setFill(); context.fill(box) }
            let text = (emoji ?? name.initials) as NSString
            let font = UIFont.systemFont(ofSize: emoji == nil ? height * 0.46 : height * 1.12, weight: .bold)
            let look: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.white]
            let room = text.size(withAttributes: look)
            text.draw(at: CGPoint(x: (box.width - room.width) / 2, y: (box.height - room.height) / 2), withAttributes: look)
        }
        storeDrawn(image, for: key)
        return image
    }
}

private struct AndyNamesKey: EnvironmentKey { static let defaultValue: [AndyName] = [] }

extension EnvironmentValues {
    var andyNames: [AndyName] {
        get { self[AndyNamesKey.self] }
        set { self[AndyNamesKey.self] = newValue }
    }
}

enum AndyNaming {
    /// Turns every whole mention into a link. Web links stay web links.
    static func linked(_ value: AttributedString, _ names: [AndyName]) -> AttributedString {
        var out = value
        // Longer names first, so "Illinois Tool Works" is not cut short.
        for name in names.sorted(by: { ($0.typed ?? $0.name).count > ($1.typed ?? $1.name).count }) {
            let words = name.typed ?? name.name
            var from = out.startIndex
            while from < out.endIndex, let found = out[from...].range(of: words) {
                from = found.upperBound
                let before = found.lowerBound > out.startIndex ? out.characters[out.index(beforeCharacter: found.lowerBound)] : " "
                let after = found.upperBound < out.endIndex ? out.characters[found.upperBound] : " "
                let marked = out[found].runs.contains { $0.link?.scheme == "name" }
                let taken = out[found].runs.contains { $0.link != nil && $0.link?.scheme != "name" }
                guard !joins(before), !joins(after), !taken else { continue }
                // A single word is only a name where Andy says so.
                if !words.contains(" "), name.typed == nil, name.kind != .country, !marked { continue }
                out[found].link = name.link
            }
        }
        let loose = out.runs.filter { $0.link?.scheme == "name" }.map(\.range)
        for range in loose { out[range].link = nil }
        return out
    }

    private static func joins(_ character: Character) -> Bool { character.isLetter || character.isNumber }
}

/// Text in which people and companies carry their picture and open on tap.
struct AndyRichText: View {
    let value: AttributedString
    @Environment(\.andyNames) private var names

    init(_ value: AttributedString) { self.value = value }

    var body: some View {
        if names.isEmpty { Text(value) } else { AndyNamedText(value: value, names: names) }
    }
}

private struct AndyNamedText: View {
    let value: AttributedString
    let names: [AndyName]
    @ObservedObject private var faces = AndyFaces.shared
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 19

    var body: some View {
        let linked = AndyNaming.linked(value, names)
        var seen: Set<String> = []
        return linked.runs.reduce(Text(verbatim: "")) { out, run in
            let piece = AttributedString(linked[run.range])
            guard let link = run.link, link.scheme == "andy-name", let name = names.first(where: { $0.link == link }) else { return out + Text(piece) }
            var words = piece
            words.foregroundColor = AndyTheme.text
            words.underlineStyle = nil
            let text = Text(words).fontWeight(.semibold)
            guard seen.insert(name.id).inserted else { return out + text }
            var next = out
            if name.kind != .party { next = next + Text(Image(uiImage: faces.inline(name, height: height))).baselineOffset(-4) + Text(verbatim: "\u{00A0}") }
            next = next + text
            if name.discord != nil {
                next = next + Text(verbatim: "\u{00A0}") + Text(Image("logo-discord-small")).foregroundColor(AndyDiscordBadge.tint).baselineOffset(-1)
            }
            if let ticker = name.ticker {
                next = next + Text(verbatim: "\u{00A0}\(ticker)").font(.caption.weight(.semibold).monospaced()).foregroundColor(AndyTheme.accent)
            }
            return next
        }
    }
}

struct AndyFace: View {
    let name: AndyName
    var size: CGFloat = 38
    @ObservedObject private var faces = AndyFaces.shared

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: name.round ? size / 2 : size * 0.24, style: .continuous)
        Image(uiImage: faces.inline(name, height: size))
            .overlay { shape.strokeBorder(AndyTheme.border, lineWidth: 0.7) }
            .accessibilityHidden(true)
    }
}

struct AndyDiscordBadge: View {
    static let tint = AndyTheme.adaptive(0x8C96FF, 0x4752C4)
    let discord: AndyName.Discord
    var small = true

    var body: some View {
        HStack(spacing: 5) {
            Image("logo-discord").resizable().scaledToFit().frame(width: small ? 13 : 17, height: small ? 13 : 17).foregroundStyle(Self.tint)
            if !small { Text(discord.name.map { "@\($0)" } ?? "Discord linked").lineLimit(1) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(discord.name.map { "Discord: \($0)" } ?? "Discord linked")
    }
}

/// One line of a list of people: who, why, and how sure.
struct AndyPeopleRow: Equatable {
    let who: [String]
    let detail: String
    let value: String
    let tone: AndyTone?

    static func rows(_ value: JSONValue) -> [AndyPeopleRow] {
        value.array.prefix(8).compactMap { item in
            let list = item["who"].array.compactMap { nonempty($0) }
            let who = list.isEmpty ? [nonempty(item["who"])].compactMap { $0 } : list
            return who.isEmpty ? nil : AndyPeopleRow(who: Array(who.prefix(4)), detail: item["detail"].string, value: item["value"].string, tone: AndyTone(rawValue: item["tone"].string))
        }
    }
}

struct AndyPeopleCard: View {
    let rows: [AndyPeopleRow]
    @Environment(\.andyNames) private var names
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                if index > 0 { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
                line(row)
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 22)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-people")
    }

    private func known(_ who: String) -> AndyName? { names.first { $0.name == who } }

    private func line(_ row: AndyPeopleRow) -> some View {
        let found = row.who.compactMap(known)
        return HStack(alignment: .top, spacing: 12) {
            if !found.isEmpty {
                HStack(spacing: -11) {
                    ForEach(found) { name in
                        Button { open(name) } label: { AndyFace(name: name, size: 36) }.buttonStyle(AndyPress()).accessibilityHidden(true)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 3) {
                ForEach(row.who, id: \.self) { who in
                    if let name = known(who) {
                        Button { open(name) } label: {
                            HStack(spacing: 6) {
                                Text(who).font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading)
                                if let discord = name.discord { AndyDiscordBadge(discord: discord) }
                                if let ticker = name.ticker { Text(ticker).font(.caption.weight(.semibold).monospaced()).foregroundStyle(AndyTheme.accent) }
                                if name.kind != .country, let flag = AndyName.emoji(name.country) { Text(flag).font(.caption) }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(AndyPress())
                        .accessibilityIdentifier("andy-person-\(name.key)")
                    } else {
                        Text(who).font(.subheadline.weight(.semibold))
                    }
                }
                if !row.detail.isEmpty {
                    Text(inline(row.detail)).font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 4)
            if !row.value.isEmpty {
                Text(row.value).font(.subheadline.weight(.semibold)).monospacedDigit().foregroundStyle(row.tone.map { $0 == .calm ? AndyTheme.text : $0.color } ?? AndyTheme.text)
            }
        }
        .padding(.vertical, 11)
    }

    private func open(_ name: AndyName) {
        AndyHaptics.light()
        if let link = name.link { openURL(link) }
    }
}

/// Everything known about one name, and what can be done with it.
struct AndyNameSheet: View {
    let name: AndyName
    let ask: (String) -> Void
    let close: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 15) {
                    AndyFace(name: name, size: 68)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(name.name).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        if let subtitle { Text(subtitle).font(.subheadline).foregroundStyle(AndyTheme.muted) }
                    }
                    Spacer(minLength: 0)
                }
                let facts = facts
                if !facts.isEmpty || name.kind == .player {
                    VStack(spacing: 0) {
                        ForEach(Array(facts.enumerated()), id: \.offset) { index, fact in
                            if index > 0 { rule }
                            row(fact.0) { Text(fact.1).multilineTextAlignment(.trailing) }
                        }
                        if name.kind == .player {
                            if !facts.isEmpty { rule }
                            row("Discord") {
                                if let discord = name.discord, let url = discord.url {
                                    Button { UIApplication.shared.open(url) } label: { AndyDiscordBadge(discord: discord, small: false) }.buttonStyle(AndyPress())
                                } else {
                                    Text("Not linked").foregroundStyle(AndyTheme.muted)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .andyCard(radius: 22)
                }
                VStack(spacing: 9) {
                    if let url = name.url {
                        Button("Open in the game") { close(); AndyPresent.page(url) }.buttonStyle(AndyPill(wide: true)).accessibilityIdentifier("andy-name-open")
                    }
                    ForEach(asks, id: \.self) { question in
                        Button(question) { close(); ask(question) }.buttonStyle(AndyPill(solid: false, wide: true))
                    }
                }
            }
            .padding(20)
            .padding(.top, 10)
        }
        .foregroundStyle(AndyTheme.text)
        .tint(AndyTheme.accent)
        .background(AndyTheme.background.ignoresSafeArea())
        .accessibilityIdentifier("andy-name-sheet")
    }

    private var subtitle: String? {
        let place = [AndyName.emoji(name.country), name.kind == .country ? nil : [name.state, name.countryName].compactMap { $0 }.joined(separator: ", ")]
        let text = place.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        return text.isEmpty ? nil : text
    }

    private var facts: [(String, String)] {
        var out: [(String, String)] = []
        if name.banned { out.append(("Account", "Banned")) }
        if name.kind == .politician { out.append(("Played by", "The game")) }
        if let party = name.party { out.append(("Party", party)) }
        if let office = name.office { out.append(("Office", office)) }
        if let ticker = name.ticker { out.append(("Ticker", ticker)) }
        if let price = name.price { out.append(("Share price", price.formatted(.number.precision(.fractionLength(2))))) }
        if let head = name.head { out.append(("Run by", head)) }
        return out
    }

    private var asks: [String] {
        switch name.kind {
        case .player: return ["What has \(name.name) been doing lately?", "Check \(name.name) for linked accounts"]
        case .politician: return ["What has \(name.name) been doing lately?"]
        case .company: return ["How is \(name.name) doing?"]
        case .party: return ["How is \(name.name) doing?"]
        case .country: return ["How is \(name.name) doing right now?"]
        }
    }

    private var rule: some View { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }

    private func row(_ title: String, @ViewBuilder _ value: () -> some View) -> some View {
        HStack(spacing: 12) {
            Text(title).foregroundStyle(AndyTheme.muted)
            Spacer(minLength: 8)
            value()
        }
        .font(.subheadline)
        .frame(minHeight: 46)
    }
}

/// Opens cards and pages over whatever is on screen, sheets included.
@MainActor
enum AndyPresent {
    private static var top: UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var next = scene?.windows.first(where: \.isKeyWindow)?.rootViewController
        while let above = next?.presentedViewController, !above.isBeingDismissed { next = above }
        return next
    }

    static func page(_ url: URL) {
        let page = SFSafariViewController(url: url)
        page.dismissButtonStyle = .close
        top?.present(page, animated: true)
    }

    static func share(_ items: [Any]) {
        guard let top else { return }
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        // An iPad shows this as a bubble and needs to know where from.
        sheet.popoverPresentationController?.sourceView = top.view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        top.present(sheet, animated: true)
    }

    static func card(_ name: AndyName, ask: @escaping (String) -> Void) {
        guard let top else { return }
        weak var shown: UIViewController?
        let sheet = UIHostingController(rootView: AndyNameSheet(name: name, ask: ask) { shown?.dismiss(animated: true) })
        shown = sheet
        sheet.overrideUserInterfaceStyle = top.traitCollection.userInterfaceStyle
        sheet.sheetPresentationController?.detents = [.medium(), .large()]
        sheet.sheetPresentationController?.prefersGrabberVisible = true
        sheet.sheetPresentationController?.preferredCornerRadius = 30
        top.present(sheet, animated: true)
    }
}
