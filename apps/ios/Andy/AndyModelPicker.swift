import SwiftUI

struct AndyModelProvider: Identifiable, Equatable {
    let id: String
    let name: String
    let models: [String]
}

/// How often each model answers, kept on this phone. Older use fades, so the
/// list follows what the owner reaches for now.
struct AndyModelUse: Codable, Equatable {
    private(set) var scores: [String: Double] = [:]
    static let key = "andy-model-use"

    mutating func record(_ model: String) {
        scores = scores.mapValues { $0 * 0.97 }.filter { $0.value > 0.05 }
        scores[model, default: 0] += 1
    }

    /// The favourites that can still be picked, most used first.
    func top(_ count: Int, from providers: [AndyModelProvider]) -> [String] {
        let available = Set(providers.flatMap { provider in provider.models.map { "\(provider.id)/\($0)" } })
        return scores.filter { available.contains($0.key) }
            .sorted { $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value }
            .prefix(count).map(\.key)
    }

    static func load(_ defaults: UserDefaults = .standard) -> AndyModelUse {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(AndyModelUse.self, from: $0) } ?? AndyModelUse()
    }

    func save(_ defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }
}

/// Every model Andy is signed in to, grouped by who runs it.
struct AndyModelPicker: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var expanded: Set<String> = []
    /// Enough to pick from at a glance. Search and "more" reach the rest.
    static let shown = 5

    private var needle: String { search.trimmingCharacters(in: .whitespaces) }

    static func matching(_ needle: String, in providers: [AndyModelProvider]) -> [AndyModelProvider] {
        guard !needle.isEmpty else { return providers }
        return providers.compactMap { provider in
            if provider.name.localizedCaseInsensitiveContains(needle) { return provider }
            let models = provider.models.filter { $0.localizedCaseInsensitiveContains(needle) }
            return models.isEmpty ? nil : AndyModelProvider(id: provider.id, name: provider.name, models: models)
        }
    }

    var body: some View {
        let providers = Self.matching(needle, in: store.modelProviders)
        let favourites = store.modelUse.top(4, from: store.modelProviders)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                AndySheetHeader(title: "Model")
                HStack(spacing: 9) {
                    Image(systemName: "magnifyingglass").foregroundStyle(AndyTheme.muted)
                    TextField("Search models", text: $search)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("andy-model-search")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 46)
                .background(AndyTheme.surface, in: Capsule())
                .padding(.vertical, 14)
                if needle.isEmpty {
                    if let plans = store.planState { Text(plans).font(.footnote).foregroundStyle(AndyTheme.muted).padding(.bottom, 8) }
                    row("Automatic", value: nil, detail: "Andy picks")
                    if !favourites.isEmpty {
                        heading("Most used")
                        ForEach(favourites, id: \.self) { value in
                            row(AndyFormat.modelName(value), value: value, detail: providerName(value), section: "used")
                        }
                    }
                }
                ForEach(providers) { provider in
                    heading(provider.name)
                    let all = !needle.isEmpty || expanded.contains(provider.id)
                    ForEach(all ? provider.models : Array(provider.models.prefix(Self.shown)), id: \.self) { model in
                        row(AndyFormat.modelName(model), value: "\(provider.id)/\(model)")
                    }
                    if !all, provider.models.count > Self.shown {
                        Button {
                            AndyHaptics.light()
                            withAnimation(AndyMotion.quick) { _ = expanded.insert(provider.id) }
                        } label: {
                            Text("\(provider.models.count - Self.shown) more").font(.footnote.weight(.medium)).foregroundStyle(AndyTheme.muted)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(AndyPress())
                        .accessibilityIdentifier("andy-more-\(provider.id)")
                    }
                }
                if providers.isEmpty {
                    Text(needle.isEmpty ? "Models did not load. Close this and try again." : "No model matches that.")
                        .font(.subheadline)
                        .foregroundStyle(AndyTheme.muted)
                        .padding(.top, 22)
                }
            }
            .padding(16)
        }
        .animation(AndyMotion.quick, value: needle)
        .scrollDismissesKeyboard(.immediately)
        .background(AndyTheme.background.ignoresSafeArea())
        .foregroundStyle(AndyTheme.text)
        .task { await store.loadModels() }
    }

    private func heading(_ text: String) -> some View {
        Text(text)
            .font(.footnote.weight(.medium))
            .foregroundStyle(AndyTheme.muted)
            .padding(.top, 22)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func providerName(_ value: String) -> String? {
        store.modelProviders.first { value.hasPrefix($0.id + "/") }?.name
    }

    private func row(_ title: String, value: String?, detail: String? = nil, section: String = "model") -> some View {
        let chosen = store.isChosen(value)
        return Button {
            AndyHaptics.light()
            store.setModel(value)
            dismiss()
        } label: {
            HStack(spacing: 10) {
                if let value { AndyBrandMark(brand: AndyBrand(model: value), size: 18).frame(width: 24) }
                Text(title).font(.callout).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if let detail { Text(detail).font(.footnote).foregroundStyle(AndyTheme.muted).lineLimit(1) }
                if chosen { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
            }
            .frame(minHeight: 46)
            .contentShape(Rectangle())
        }
        .buttonStyle(AndyPress())
        .overlay(alignment: .bottom) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier(value.map { "andy-\(section)-\($0)" } ?? "andy-model-default")
    }
}
