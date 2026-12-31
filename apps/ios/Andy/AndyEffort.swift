import SwiftUI

/// How hard Andy works on a message. This is the size of the job, not a model
/// setting: each step picks its own model and how long that model thinks.
enum AndyEffort: String, CaseIterable, Identifiable {
    case low, medium, mediumHigh = "medium_high", high, max

    var id: String { rawValue }

    var name: String {
        switch self {
        case .low: return "Low"
        case .medium: return "Medium"
        case .mediumHigh: return "Medium high"
        case .high: return "High"
        case .max: return "Max"
        }
    }

    var fits: String {
        switch self {
        case .low: return "Quick answers"
        case .medium: return "Everyday questions"
        case .mediumHigh: return "Work with several steps"
        case .high: return "Hard problems"
        case .max: return "The biggest jobs"
        }
    }

    /// 0 is cool, 1 is as hot as it gets.
    var heat: Double {
        switch self {
        case .low: return 0.12
        case .medium: return 0.3
        case .mediumHigh: return 0.5
        case .high: return 0.72
        case .max: return 1
        }
    }

    var burns: Bool { self == .high || self == .max }

    var tint: Color {
        switch self {
        case .low: return AndyTheme.accent
        case .medium: return AndyTheme.adaptive(0x8DB8EC, 0x33639E)
        case .mediumHigh: return AndyTheme.adaptive(0xE6BC7C, 0x8A5A14)
        case .high: return AndyTheme.adaptive(0xF7A35C, 0xA84C10)
        case .max: return AndyTheme.adaptive(0xFF8A52, 0xB23A10)
        }
    }
}

/// What the server chose for one message.
struct AndyRoute: Equatable {
    let level: AndyEffort
    var model: String? = nil
    /// Where it ran, only if the server says.
    var place: String? = nil
}

/// The model behind each effort step.
struct AndyEffortLevel: Equatable {
    let level: AndyEffort
    /// Who would do it right now.
    let model: String
    /// Everyone who may, first choice first. Which one it is depends on what is left of each plan.
    var models: [String] = []

    var shown: [String] { models.count > 1 ? models : [model] }
}

/// The models that share a level, fading from one to the next. Every row turns over together.
struct AndyModelTurns: View {
    let models: [String]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let hold = 2.4

    var body: some View {
        if models.count < 2 || reduceMotion || AndyMotion.frozen {
            label(models.first ?? "")
        } else {
            TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: 0), by: Self.hold)) { context in
                let turn = Int((context.date.timeIntervalSinceReferenceDate / Self.hold).rounded()) % models.count
                ZStack(alignment: .trailing) {
                    ForEach(Array(models.enumerated()), id: \.offset) { index, model in
                        label(model).opacity(index == turn ? 1 : 0)
                    }
                }
                .animation(.easeInOut(duration: 0.7), value: turn)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(models.map(AndyFormat.modelName).joined(separator: " or "))
        }
    }

    private func label(_ model: String) -> some View {
        HStack(spacing: 13) {
            Text(AndyFormat.modelName(model)).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1)
            AndyBrandMark(brand: AndyBrand(model: model), size: 16)
        }
    }
}

/// Where the reel is at a moment: steady while it spins, then a slowing run
/// into its answer with a small overshoot.
struct AndyReelMotion: Equatable {
    static let speed = 13.0
    private static let spring = 1.2

    let count: Int
    private var from: Double
    private var began: Date
    private(set) var goal: Double?
    private(set) var landing: TimeInterval = 0

    init(count: Int, at now: Date) {
        self.count = count
        from = 0
        began = now
    }

    func position(_ now: Date) -> Double {
        let passed = max(0, now.timeIntervalSince(began))
        guard let goal else {
            // Gathers speed for a moment before it is a blur.
            return from + Self.speed * (passed - 0.16 * (1 - exp(-passed / 0.16)))
        }
        let part = min(1, passed / landing) - 1
        return from + (goal - from) * (1 + (Self.spring + 1) * part * part * part + Self.spring * part * part)
    }

    mutating func land(on index: Int, at now: Date) {
        guard goal == nil else { return }
        from = position(now)
        began = now
        let slope = Self.spring + 3
        let nearest = from + Self.speed * 0.9 / slope
        var goal = (nearest / Double(count)).rounded(.down) * Double(count) + Double(index)
        while goal < nearest { goal += Double(count) }
        self.goal = goal
        landing = min(1.4, max(0.9, (goal - from) * slope / Self.speed))
    }

    func index(_ row: Int) -> Int { ((row % count) + count) % count }

    /// When a landing drum comes to rest.
    var rests: Date? { goal == nil ? nil : began.addingTimeInterval(landing) }
}

/// Where each spinner stands for each answer. It is kept apart from the views,
/// so leaving a conversation or the app cannot start a spin over: an answer
/// gets one start and one landing.
@MainActor
final class AndySpinBook {
    private struct Spin {
        /// Nil once it has settled.
        var motion: AndyReelMotion?
        let began: Date
    }

    private var spins: [String: Spin] = [:]
    private var order: [String] = []

    func settled(_ key: String) -> Bool { spins[key].map { $0.motion == nil } ?? false }

    func motion(_ key: String) -> AndyReelMotion? { spins[key]?.motion }

    func began(_ key: String) -> Date? { spins[key]?.began }

    /// The spin for this answer, begun the first time it is asked for. Nil once it has settled.
    func start(_ key: String, count: Int, at now: Date) -> AndyReelMotion? {
        if let spin = spins[key] { return spin.motion }
        let motion = AndyReelMotion(count: count, at: now)
        spins[key] = Spin(motion: motion, began: now)
        order.append(key)
        if order.count > 100 { spins[order.removeFirst()] = nil }
        return motion
    }

    /// Sends the drum to its answer. Only the first call moves it.
    func land(_ key: String, on index: Int, at now: Date) -> AndyReelMotion? {
        guard var motion = spins[key]?.motion else { return nil }
        motion.land(on: index, at: now)
        spins[key]?.motion = motion
        return motion
    }

    /// True only for the call that brought it to rest.
    @discardableResult
    func settle(_ key: String) -> Bool {
        guard spins[key]?.motion != nil else { return false }
        spins[key]?.motion = nil
        return true
    }
}

/// Names on a small drum, turning behind a window.
private struct AndyReel: View {
    let motion: AndyReelMotion
    private let levels = AndyEffort.allCases
    private let height: CGFloat = 20
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    init(motion: AndyReelMotion) { self.motion = motion }

    var body: some View {
        let fast = motion.goal == nil
        TimelineView(.animation(minimumInterval: 1 / Double(AndyMotion.frameRate), paused: resting || scenePhase != .active)) { context in
            let position = motion.position(context.date)
            let row = Int(position.rounded(.down))
            let part = position - position.rounded(.down)
            ZStack {
                ForEach(-1..<3, id: \.self) { step in
                    let away = part - Double(step)
                    let level = levels[motion.index(row + step)]
                    Text(level.name)
                        .foregroundStyle(level.tint)
                        .scaleEffect(y: fast ? 1.3 : 1)
                        .rotation3DEffect(.degrees(-58 * away), axis: (x: 1, y: 0, z: 0), perspective: 0.5)
                        .opacity(max(0, 1 - abs(away) * 0.62))
                        .offset(y: away * height)
                }
            }
            .blur(radius: fast ? 1.1 : 0)
        }
        .frame(width: 100, height: 30)
        .clipped()
        .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.32), .init(color: .black, location: 0.68), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
    }
}

/// The moment the reel lands: a ring runs outward and sparks fly, more of them
/// the harder the job.
private struct AndyBurst: View {
    static let reach: CGFloat = 46
    static let length = 0.9
    let start: Date
    let tint: Color
    let power: Double
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / Double(AndyMotion.frameRate), paused: resting || scenePhase != .active)) { context in
            let part = min(1, max(0, context.date.timeIntervalSince(start) / Self.length))
            Canvas { canvas, size in
                guard part < 1 else { return }
                let out = 1 - pow(1 - part, 3)
                let pill = CGRect(x: Self.reach, y: Self.reach, width: size.width - Self.reach * 2, height: size.height - Self.reach * 2)
                let ring = pill.insetBy(dx: -26 * out * (0.5 + power * 0.5), dy: -26 * out * (0.5 + power * 0.5))
                canvas.stroke(
                    Path(roundedRect: ring, cornerRadius: ring.height / 2),
                    with: .color(tint.opacity((1 - part) * (0.35 + 0.5 * power))),
                    lineWidth: 0.4 + 2.2 * (1 - part)
                )
                canvas.blendMode = .plusLighter
                for index in 0..<Int(4 + 18 * power) {
                    let seed = Double(index)
                    let angle = seed * 2.39996 + 0.4
                    let push = (18 + (seed * 0.618).truncatingRemainder(dividingBy: 1) * 26) * (0.55 + 0.45 * power)
                    let x = pill.midX + cos(angle) * (pill.width / 2 + push * out)
                    let y = pill.midY + sin(angle) * (pill.height / 2 + push * out) + 20 * part * part
                    let radius = (1 - part) * (1 + (seed * 0.377).truncatingRemainder(dividingBy: 1) * 1.3)
                    canvas.fill(
                        Path(ellipseIn: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)),
                        with: .color(tint.opacity(1 - part))
                    )
                }
            }
        }
        .padding(-Self.reach)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// A soft light behind the pill that breathes while Andy works.
private struct AndyHalo: View {
    let tint: Color
    let heat: Double
    @State private var full = false
    @Environment(\.andyResting) private var resting

    var body: some View {
        breath.id(resting)
    }

    private var breath: some View {
        Capsule()
            .fill(tint)
            .blur(radius: 7 + 9 * heat)
            .opacity((full ? 0.62 : 0.34) * heat + 0.05)
            .scaleEffect(full ? 1.1 : 0.98)
            .onAppear {
                full = false
                guard !resting, !AndyMotion.calm, !AndyMotion.saving, !AndyMotion.frozen else { return }
                withAnimation(.easeInOut(duration: 1.7 - 0.8 * heat).repeatForever(autoreverses: true)) { full = true }
            }
            .allowsHitTesting(false)
    }
}

/// Shows how hard Andy is working and opens the choice. While he decides it
/// spins, then lands: a light glow for small jobs, fire for the big ones.
struct AndyEffortPill: View {
    /// Nil when Andy decides for himself.
    let fixed: AndyEffort?
    let level: AndyEffort?
    let deciding: Bool
    let working: Bool
    /// The answer this is deciding, and where its spin is kept.
    let answer: String?
    let book: AndySpinBook
    /// Tells the composer how much light to catch.
    let light: (AndyEffort?) -> Void
    let open: () -> Void

    @State private var motion: AndyReelMotion?
    @State private var burst: Date?
    @State private var punch: CGFloat = 1
    /// The fire outlives the work by a moment so it can die down.
    @State private var fire: Double?
    @State private var burning = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Moment: Equatable {
        let answer: String?
        let deciding: Bool
        let level: AndyEffort?
    }

    private var calm: Bool { reduceMotion || AndyMotion.frozen }
    private var spinning: Bool { motion != nil || (deciding && fixed == nil && !calm && !(answer.map { book.settled($0) } ?? false)) }
    private var hot: AndyEffort? { spinning ? nil : working ? level ?? fixed : fixed }
    private var word: String { hot?.name ?? "Auto" }
    private var alight: AndyEffort? { working && !spinning ? hot : nil }

    var body: some View {
        Button {
            AndyHaptics.light()
            open()
        } label: {
            ZStack {
                if let motion {
                    AndyReel(motion: motion).transition(.opacity)
                } else {
                    Text(word).lineLimit(1).padding(.horizontal, 12).id(word).transition(.blurReplace)
                }
            }
            .font(.footnote.weight(hot == nil && motion == nil ? .regular : .semibold))
            .foregroundStyle(hot?.tint ?? AndyTheme.muted)
            .frame(height: 30)
            .background(alight?.burns == true ? AndyTheme.solid.opacity(0.80) : AndyTheme.raised, in: Capsule())
            .overlay {
                Capsule().strokeBorder(
                    LinearGradient(colors: [(hot?.tint ?? .clear).opacity(0.3 + 0.65 * heat), (hot?.tint ?? .clear).opacity(0.12 + 0.3 * heat)], startPoint: .top, endPoint: .bottom),
                    lineWidth: 1
                )
            }
            .background { if let alight { AndyHalo(tint: alight.tint, heat: alight.heat).id(alight).transition(.opacity) } }
            .background {
                if let fire {
                    AndyFlame(heat: burning ? fire : 0)
                        .padding(.horizontal, -AndyFlame.aside)
                        .padding(.top, -AndyFlame.above)
                        .padding(.bottom, -AndyFlame.below)
                }
            }
            .overlay { if let burst, let hot { AndyBurst(start: burst, tint: hot.tint, power: hot.heat) } }
            .scaleEffect(punch)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .fixedSize(horizontal: true, vertical: false)
        .animation(AndyMotion.settle, value: word)
        .animation(AndyMotion.drift, value: working)
        .animation(AndyMotion.settle, value: motion == nil)
        .task(id: Moment(answer: answer, deciding: deciding, level: level)) { await turn() }
        .onChange(of: alight, initial: true) { _, now in
            light(now)
            stoke(now)
        }
        .onDisappear { light(nil) }
        .accessibilityLabel("Effort")
        .accessibilityValue(spinning ? "Deciding" : word)
        .accessibilityIdentifier("andy-effort-pill")
    }

    private var heat: Double { hot.map { working ? $0.heat : $0.heat * 0.35 } ?? 0 }

    private func stoke(_ level: AndyEffort?) {
        if let level, level.burns {
            fire = level.heat
            burning = true
        } else if fire != nil {
            burning = false
            Task {
                try? await Task.sleep(for: .seconds(1.1))
                if !burning { fire = nil }
            }
        }
    }

    private func turn() async {
        guard let answer else { motion = nil; return }
        guard fixed == nil, !calm else {
            book.settle(answer)
            motion = nil
            return
        }
        if deciding {
            motion = book.start(answer, count: AndyEffort.allCases.count, at: Date())
            return
        }
        guard let moving = book.motion(answer) else { motion = nil; return }
        guard let level, let index = AndyEffort.allCases.firstIndex(of: level) else {
            book.settle(answer)
            motion = nil
            return
        }
        motion = moving
        if moving.goal == nil {
            // An answer that comes back at once still gets a real spin.
            let left = 0.85 - Date().timeIntervalSince(book.began(answer) ?? .distantPast)
            if left > 0 { try? await Task.sleep(for: .seconds(left)) }
            guard !Task.isCancelled else { return }
            motion = book.land(answer, on: index, at: Date())
        }
        guard let landing = motion, let end = landing.rests, end > Date() else {
            // It came to rest while nobody was looking.
            book.settle(answer)
            motion = nil
            return
        }
        // One tick for every name that goes by as it slows.
        var row = Int(landing.position(Date()).rounded())
        while Date() < end {
            try? await Task.sleep(for: .milliseconds(33))
            guard !Task.isCancelled else { return }
            let now = Int(landing.position(Date()).rounded())
            if now != row {
                row = now
                AndyHaptics.tick()
            }
        }
        motion = nil
        guard book.settle(answer) else { return }
        burst = Date()
        if level.burns { AndyHaptics.medium() } else { AndyHaptics.light() }
        withAnimation(AndyMotion.press) { punch = 1 + 0.10 * level.heat + 0.02 }
        try? await Task.sleep(for: .milliseconds(90))
        withAnimation(AndyMotion.pop) { punch = 1 }
        try? await Task.sleep(for: .seconds(AndyBurst.length))
        burst = nil
    }
}

/// Effort first, then the model for anyone who wants a particular one.
struct AndyEffortSheet: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss
    @State private var showModels = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                AndySheetHeader(title: "Effort").padding(.bottom, 12)
                row(nil)
                ForEach(AndyEffort.allCases) { row($0) }
                if store.capabilities.models {
                    Button { showModels = true } label: {
                        HStack(spacing: 10) {
                            Text("Model").font(.callout.weight(.medium))
                            Spacer(minLength: 8)
                            if let brand = AndyBrand(model: store.chosenModel) { AndyBrandMark(brand: brand, size: 16) }
                            Text(store.chosenModel.map(AndyFormat.modelName) ?? "Automatic").font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1).truncationMode(.middle)
                            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(AndyTheme.muted)
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 54)
                        .contentShape(Rectangle())
                        .andyCard(radius: 22)
                    }
                    .buttonStyle(AndyPress())
                    .padding(.top, 20)
                    .accessibilityIdentifier("andy-effort-model")
                }
                if store.chosenModel != nil {
                    Text("This conversation always uses the model you picked. Effort changes how long it thinks.")
                        .font(.footnote).foregroundStyle(AndyTheme.muted).padding(.horizontal, 6).padding(.top, 10)
                }
            }
            .padding(16)
        }
        .background(AndyTheme.background.ignoresSafeArea())
        .foregroundStyle(AndyTheme.text)
        .presentationDetents([.fraction(0.78), .large])
        .task { await store.loadModels() }
        .sheet(isPresented: $showModels) { AndyModelPicker().environmentObject(store) }
    }

    private func models(_ effort: AndyEffort) -> [String]? {
        guard store.chosenModel == nil else { return nil }
        return store.effortLevels.first { $0.level == effort }?.shown
    }

    private func row(_ effort: AndyEffort?) -> some View {
        let chosen = store.chosenEffort == effort
        return Button {
            AndyHaptics.light()
            store.setEffort(effort)
            dismiss()
        } label: {
            HStack(spacing: 13) {
                Image(systemName: effort == nil ? "wand.and.stars" : effort?.burns == true ? "flame.fill" : "circle.fill")
                    .font(.system(size: effort == nil || effort?.burns == true ? 16 : 9))
                    .foregroundStyle(effort?.tint ?? AndyTheme.accent)
                    .shadow(color: (effort?.tint ?? .clear).opacity(effort?.heat ?? 0), radius: 6)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 1) {
                    Text(effort?.name ?? "Auto").font(.callout.weight(.medium))
                    Text(effort?.fits ?? "Andy sizes up each message").font(.footnote).foregroundStyle(AndyTheme.muted)
                }
                Spacer(minLength: 8)
                if let names = effort.flatMap(models) { AndyModelTurns(models: names) }
                if chosen { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
            }
            .frame(minHeight: 58)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .overlay(alignment: .bottom) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("andy-effort-\(effort?.rawValue ?? "auto")")
    }
}
