import SwiftUI

struct AndyModelProvider: Identifiable, Equatable {
    let id: String
    let name: String
    let models: [String]
}

/// Every model Andy is signed in to, grouped by who runs it.
struct AndyModelPicker: View {
    @EnvironmentObject private var store: AndyStore
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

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
                    row("Andy's default", value: nil)
                }
                ForEach(providers) { provider in
                    Text(provider.name)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(AndyTheme.muted)
                        .padding(.top, 22)
                        .padding(.bottom, 4)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(provider.models, id: \.self) { model in
                        row(model, value: "\(provider.id)/\(model)")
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
        .scrollDismissesKeyboard(.immediately)
        .background(AndyTheme.background.ignoresSafeArea())
        .foregroundStyle(AndyTheme.text)
        .task { await store.loadModels() }
    }

    private func row(_ title: String, value: String?) -> some View {
        let chosen = store.isChosen(value)
        return Button {
            AndyHaptics.light()
            store.setModel(value)
            dismiss()
        } label: {
            HStack(spacing: 10) {
                Text(title).font(.callout).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if chosen { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
            }
            .frame(minHeight: 46)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .overlay(alignment: .bottom) { Rectangle().fill(AndyTheme.hairline).frame(height: 0.7) }
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier(value.map { "andy-model-\($0)" } ?? "andy-model-default")
    }
}
