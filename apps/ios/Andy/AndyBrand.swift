import SwiftUI

/// Who made a model, with their real mark and colours. The mark is drawn from
/// one shape and tinted, so it suits light and dark screens alike.
enum AndyBrand: String, CaseIterable {
    case deepseek, gemini, claude, openai, qwen, zhipu, moonshot, minimax, mistral, grok, meta, nvidia, ollama

    private static let signs: [(String, AndyBrand)] = [
        ("deepseek", .deepseek), ("gemini", .gemini), ("gemma", .gemini), ("claude", .claude), ("gpt", .openai), ("codex", .openai),
        ("qwen", .qwen), ("glm", .zhipu), ("kimi", .moonshot), ("minimax", .minimax), ("mistral", .mistral), ("devstral", .mistral),
        ("grok", .grok), ("muse", .meta), ("llama", .meta), ("nemotron", .nvidia),
        // Last, so a Claude or GPT model served through it keeps its own maker.
        ("antigravity", .gemini)
    ]

    init?(model: String?) {
        guard let name = model?.lowercased(), let found = Self.signs.first(where: { name.contains($0.0) }) else { return nil }
        self = found.1
    }

    init?(provider: String) {
        let name = provider.lowercased()
        if name.contains("codex") || name.contains("openai") { self = .openai } else if name.contains("ollama") { self = .ollama } else if name.contains("claude") || name.contains("anthropic") { self = .claude } else if name.contains("antigravity") || name.contains("google") || name.contains("gemini") { self = .gemini } else if name.contains("nvidia") { self = .nvidia } else if name.contains("deepseek") { self = .deepseek } else { return nil }
    }

    var logo: String { "logo-\(rawValue)" }

    /// The colours of the mark, leading to trailing.
    var colors: [Color] {
        switch self {
        case .deepseek: return [AndyTheme.adaptive(0x7D93FF, 0x3A57E8), AndyTheme.adaptive(0x4D6BFE, 0x4D6BFE)]
        case .gemini: return [AndyTheme.adaptive(0x5B9BFF, 0x2F6FE4), AndyTheme.adaptive(0xA98BEB, 0x7C56C9), AndyTheme.adaptive(0xF08A94, 0xC9505F)]
        case .claude: return [AndyTheme.adaptive(0xE58A6B, 0xC15F3C), AndyTheme.adaptive(0xD97757, 0xC15F3C)]
        case .qwen: return [AndyTheme.adaptive(0x8F8BFF, 0x5650DE)]
        case .zhipu: return [AndyTheme.adaptive(0x6F88FF, 0x2F4FE0)]
        case .minimax: return [AndyTheme.adaptive(0xFF6B85, 0xD42E4C)]
        case .mistral: return [AndyTheme.adaptive(0xFFAF3D, 0xD9720B), AndyTheme.adaptive(0xFA520F, 0xD23F06)]
        case .meta: return [AndyTheme.adaptive(0x4D9BFF, 0x0866FF)]
        case .nvidia: return [AndyTheme.adaptive(0x8FD11E, 0x4F7D00)]
        case .openai, .moonshot, .grok, .ollama: return [AndyTheme.text]
        }
    }

    var tint: Color { colors.last ?? AndyTheme.text }
    var fill: LinearGradient { LinearGradient(colors: colors.count > 1 ? colors : colors + colors, startPoint: .topLeading, endPoint: .bottomTrailing) }
}

/// Who is answering: the model, its maker's mark, and where it ran when the
/// server says so. Nothing is guessed.
struct AndyMaker: Equatable {
    let name: String
    let brand: AndyBrand?
    let place: String?

    init?(model: String?, provider: String?, place: String?) {
        guard let model, !AndyFormat.modelName(model).isEmpty else { return nil }
        name = AndyFormat.modelName(model)
        brand = AndyBrand(model: model) ?? provider.flatMap { AndyBrand(provider: $0) }
        self.place = place
    }

    var line: String { place.map { name + " · " + $0 } ?? name }
}

struct AndyBrandMark: View {
    let brand: AndyBrand?
    var size: CGFloat = 16
    /// 0 is a plain mark, 1 is fully lit.
    var glow: Double = 0

    var body: some View {
        Group {
            if let brand {
                Image(brand.logo).resizable().scaledToFit().foregroundStyle(brand.fill)
                    .shadow(color: brand.tint.opacity(0.85 * glow), radius: size * 0.32)
                    .shadow(color: (brand.colors.first ?? brand.tint).opacity(0.5 * glow), radius: size * 0.75)
            } else {
                Image(systemName: "sparkle").resizable().scaledToFit().foregroundStyle(AndyTheme.muted)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension AndyFormat {
    private static let spelled = ["deepseek": "DeepSeek", "gpt": "GPT", "glm": "GLM", "minimax": "MiniMax", "oss": "OSS", "codex": "Codex"]

    /// "deepseek-v4.1-flash:1214" reads as "DeepSeek V4.1 Flash".
    static func modelName(_ raw: String) -> String {
        var words: [String] = []
        var number = false
        for part in model(raw).split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init) {
            let digits = part.allSatisfy { $0.isNumber || $0 == "." }
            if digits, number, part.count <= 2, let last = words.last, !last.contains(".") {
                words[words.count - 1] = last + "." + part
            } else {
                words.append(spelled[part.lowercased()] ?? part.prefix(1).uppercased() + part.dropFirst())
            }
            number = digits
        }
        return words.joined(separator: " ")
    }
}

/// Which model has the work. While Andy decides, the marks of every candidate
/// roll past; the right one lands and lights up in its own colours.
struct AndyModelReel: View {
    let model: String?
    let deciding: Bool
    let candidates: [String]
    /// The answer this is deciding, and where its spin is kept.
    let answer: String
    let book: AndySpinBook

    @State private var motion: AndyReelMotion?
    @State private var lit = false
    @State private var settled: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    private struct Moment: Equatable {
        let answer: String
        let deciding: Bool
        let model: String?
    }

    private var calm: Bool { reduceMotion || AndyMotion.frozen }
    private var shown: String? { [settled, model].compactMap { $0 }.first { !$0.isEmpty } }
    private var brand: AndyBrand? { AndyBrand(model: shown) }

    /// One row for each maker, so the drum never shows the same mark twice.
    private var rows: [String] {
        var seen: Set<String> = []
        return (candidates + ["deepseek", "gemini", "claude"] + [model ?? ""])
            .filter { !$0.isEmpty && seen.insert(AndyBrand(model: $0)?.rawValue ?? $0).inserted }
    }

    var body: some View {
        HStack(spacing: 8) {
            if let motion {
                drum(motion).transition(.opacity)
            } else if let shown, !AndyFormat.modelName(shown).isEmpty {
                AndyBrandMark(brand: brand, size: 17, glow: lit ? 1 : 0.35)
                    .scaleEffect(lit ? 1.16 : 1)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                Text(AndyFormat.modelName(shown))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(lit ? (brand.map { AnyShapeStyle($0.fill) } ?? AnyShapeStyle(AndyTheme.text)) : AnyShapeStyle(AndyTheme.muted))
                    .lineLimit(1)
                    .transition(.blurReplace)
            }
        }
        .frame(height: motion == nil && shown == nil ? 0 : 26, alignment: .leading)
        .animation(AndyMotion.settle, value: motion == nil)
        .animation(AndyMotion.settle, value: shown)
        .task(id: Moment(answer: answer, deciding: deciding, model: model)) { await turn() }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Model")
        .accessibilityValue(motion != nil || (deciding && !book.settled(answer)) ? "Choosing" : shown.map(AndyFormat.modelName) ?? "Automatic")
        .accessibilityIdentifier("andy-model-reel")
    }

    private func drum(_ motion: AndyReelMotion) -> some View {
        TimelineView(.animation(minimumInterval: 1 / Double(AndyMotion.frameRate), paused: resting || scenePhase != .active)) { context in
            let position = motion.position(context.date)
            let row = Int(position.rounded(.down))
            let part = position - position.rounded(.down)
            ZStack {
                ForEach(-1..<3, id: \.self) { step in
                    let away = part - Double(step)
                    AndyBrandMark(brand: AndyBrand(model: rows[motion.index(row + step) % rows.count]), size: 17, glow: max(0, 0.8 - abs(away)))
                        .rotation3DEffect(.degrees(-62 * away), axis: (x: 1, y: 0, z: 0), perspective: 0.5)
                        .opacity(max(0, 1 - abs(away) * 0.7))
                        .offset(y: away * 19)
                }
            }
            .blur(radius: motion.goal == nil ? 0.7 : 0)
        }
        .frame(width: 26, height: 26)
        .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.3), .init(color: .black, location: 0.7), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
    }

    private func turn() async {
        guard !calm else {
            book.settle(answer)
            motion = nil
            settled = model
            return
        }
        if deciding, let spinning = book.start(answer, count: rows.count, at: Date()) {
            settled = nil
            motion = spinning
            return
        }
        guard let moving = book.motion(answer) else {
            // It has had its spin, or never needed one.
            motion = nil
            settled = model
            return
        }
        let brand = AndyBrand(model: model)
        guard let model, let index = rows.firstIndex(where: { AndyBrand(model: $0) == brand }), index < moving.count else {
            book.settle(answer)
            motion = nil
            settled = self.model
            return
        }
        motion = moving
        if moving.goal == nil {
            let left = 0.85 - Date().timeIntervalSince(book.began(answer) ?? .distantPast)
            if left > 0 { try? await Task.sleep(for: .seconds(left)) }
            guard !Task.isCancelled else { return }
            motion = book.land(answer, on: index, at: Date())
        }
        let wait = motion?.rests?.timeIntervalSinceNow ?? 0
        if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
        guard !Task.isCancelled else { return }
        settled = model
        motion = nil
        // Landed while nobody was looking: no flourish after the fact.
        guard book.settle(answer), wait > 0 else { return }
        withAnimation(AndyMotion.pop) { lit = true }
        try? await Task.sleep(for: .seconds(1.5))
        withAnimation(AndyMotion.drift) { lit = false }
    }
}
