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

/// Which model has the work. While Andy decides, the marks of everyone who may
/// do it fade from one to the next.
struct AndyModelNow: View {
    let model: String?
    let deciding: Bool
    let candidates: [String]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    private static let hold = 1.6

    private var name: String { model.map(AndyFormat.modelName) ?? "" }

    /// One mark for each maker.
    private var makers: [AndyBrand] {
        var seen: Set<String> = []
        return candidates.compactMap { AndyBrand(model: $0) }.filter { seen.insert($0.rawValue).inserted }
    }

    var body: some View {
        HStack(spacing: 8) {
            if deciding {
                if !makers.isEmpty { marks.transition(.opacity) }
            } else if !name.isEmpty {
                AndyBrandMark(brand: AndyBrand(model: model), size: 17, glow: 0.35).transition(.opacity)
                Text(name).font(.footnote.weight(.medium)).foregroundStyle(AndyTheme.muted).lineLimit(1).transition(.blurReplace)
            }
        }
        .frame(height: deciding ? (makers.isEmpty ? 0 : 26) : (name.isEmpty ? 0 : 26), alignment: .leading)
        .animation(AndyMotion.settle, value: deciding)
        .animation(AndyMotion.settle, value: name)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Model")
        .accessibilityValue(deciding ? "Choosing" : name.isEmpty ? "Automatic" : name)
        .accessibilityIdentifier("andy-model-now")
    }

    @ViewBuilder private var marks: some View {
        if reduceMotion || resting || scenePhase != .active || AndyMotion.frozen {
            AndyBrandMark(brand: makers.first, size: 17, glow: 0.35)
        } else {
            TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: 0), by: Self.hold)) { context in
                let turn = Int((context.date.timeIntervalSinceReferenceDate / Self.hold).rounded()) % makers.count
                ZStack {
                    ForEach(Array(makers.enumerated()), id: \.offset) { index, maker in
                        AndyBrandMark(brand: maker, size: 17, glow: 0.35).opacity(index == turn ? 1 : 0)
                    }
                }
                .animation(.easeInOut(duration: 0.6), value: turn)
            }
        }
    }
}
