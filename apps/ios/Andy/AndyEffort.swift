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

/// Shows how hard Andy is working and opens the choice. The word fades to the
/// new one when he settles on a size for the job.
struct AndyEffortPill: View {
    /// Nil when Andy decides for himself.
    let fixed: AndyEffort?
    let level: AndyEffort?
    let deciding: Bool
    let working: Bool
    let open: () -> Void

    private var shown: AndyEffort? { working && !deciding ? level ?? fixed : fixed }
    private var word: String { shown?.name ?? "Auto" }

    var body: some View {
        Button {
            AndyHaptics.light()
            open()
        } label: {
            Text(word)
                .lineLimit(1)
                .id(word)
                .transition(.blurReplace)
                .padding(.horizontal, 12)
                .font(.footnote.weight(shown == nil ? .regular : .semibold))
                .foregroundStyle(shown?.tint ?? AndyTheme.muted)
                .frame(height: 30)
                .background(AndyTheme.raised, in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .fixedSize(horizontal: true, vertical: false)
        .animation(AndyMotion.settle, value: word)
        .accessibilityLabel("Effort")
        .accessibilityValue(deciding && fixed == nil ? "Deciding" : word)
        .accessibilityIdentifier("andy-effort-pill")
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
                Image(systemName: effort == nil ? "wand.and.stars" : "circle.fill")
                    .font(.system(size: effort == nil ? 16 : 9))
                    .foregroundStyle(effort?.tint ?? AndyTheme.accent)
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
