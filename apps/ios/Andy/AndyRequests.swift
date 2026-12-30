import Foundation
import LakesideCore
import SwiftUI

/// One finished request, from the app, a Discord room or somebody else's device.
struct AndyRequest: Equatable, Identifiable {
    let id: String
    let at: Date
    let title: String
    let detail: String
    let failed: Bool

    init?(_ value: JSONValue) {
        guard !value["id"].string.isEmpty, let time = value["at"].number else { return nil }
        id = value["id"].string
        at = Date(timeIntervalSince1970: time)
        let source = value["source"].string
        let outcome = value["outcome"].string
        let person = value["kind"].string == "tool"
        let name = value["title"].string.replacingOccurrences(of: "_", with: " ")
        title = person ? value["who"].string + ": " + name : name.isEmpty ? Self.place(source) : name
        var parts = person ? [value["asked"].string] : [name.isEmpty ? "" : Self.place(source), AndyFormat.modelName(value["model"].string)]
        if let tokens = value["tokens"].number, tokens > 0 { parts.append(tokens.formatted(.number.notation(.compactName)) + " tokens") }
        if let seconds = value["seconds"].number, seconds >= 1 { parts.append(Duration.seconds(seconds.rounded()).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow))) }
        if outcome == "limit" { parts.append("over the daily limit") } else if outcome == "failed" { parts.append("failed") }
        detail = parts.filter { !$0.isEmpty }.joined(separator: ", ")
        failed = outcome == "failed" || outcome == "limit"
    }

    static func place(_ source: String) -> String {
        switch source {
        case "app": return "App"
        case "people": return "Other people"
        default: return "#" + source
        }
    }
}

struct AndyRequestPage: Equatable {
    var items: [AndyRequest]
    var before: Double?

    init(_ value: JSONValue) {
        items = value["items"].array.compactMap(AndyRequest.init)
        before = value["nextBefore"].number
    }
}

struct AndyRequestRows: View {
    @EnvironmentObject private var store: AndyStore
    let rooms: [String]
    @State private var source = ""
    @State private var page: AndyRequestPage?
    @State private var loading = false

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                Text("From").font(.callout).foregroundStyle(AndyTheme.muted)
                Spacer()
                Picker("From", selection: $source) {
                    Text("Everywhere").tag("")
                    ForEach(["app", "people"] + rooms, id: \.self) { Text(AndyRequest.place($0)).tag($0) }
                }
                .labelsHidden()
                .accessibilityIdentifier("andy-requests-source")
            }
            if let page {
                if page.items.isEmpty { Text("Nothing yet.").font(.callout).foregroundStyle(AndyTheme.muted) }
                ForEach(page.items) { row($0) }
                if page.before != nil {
                    Button("Show more") { Task { await more() } }.buttonStyle(AndyPill(solid: false)).disabled(loading)
                }
            } else {
                Text(loading ? "Loading" : "Could not load these.").font(.callout).foregroundStyle(AndyTheme.muted)
            }
        }
        .task(id: source) {
            page = nil
            loading = true
            let found = await store.requests(source: source, before: nil)
            guard !Task.isCancelled else { return }
            page = found
            loading = false
        }
    }

    private func more() async {
        guard !loading, let before = page?.before else { return }
        let asked = source
        loading = true
        let next = await store.requests(source: asked, before: before)
        guard asked == source else { return }
        loading = false
        guard let next else { return }
        let known = Set(page?.items.map(\.id) ?? [])
        page?.items += next.items.filter { !known.contains($0.id) }
        page?.before = next.before
    }

    private func row(_ item: AndyRequest) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Text(item.title).font(.callout).lineLimit(1)
                Spacer(minLength: 10)
                Text(item.at.formatted(.relative(presentation: .numeric, unitsStyle: .narrow))).font(.footnote).foregroundStyle(AndyTheme.muted)
            }
            if !item.detail.isEmpty { Text(item.detail).font(.footnote).foregroundStyle(item.failed ? AndyTheme.danger : AndyTheme.muted).lineLimit(2) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("andy-request-\(item.id)")
    }
}
