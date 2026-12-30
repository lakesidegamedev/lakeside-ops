import Foundation
import LakesideCore
import SwiftUI

/// Who else may ask Andy, and what each of them can use. The server decides; this only shows and changes it.
struct AndyAccess: Equatable {
    struct Lever: Equatable, Identifiable {
        let id: String
        let about: String
    }

    struct Tier: Equatable, Identifiable {
        let id: String
        let daily: Int
        let on: Set<String>
        /// What this group could be given. Anything else is refused whatever is asked.
        let possible: Set<String>

        var name: String { id.capitalized }
    }

    struct Person: Equatable, Identifiable {
        let id: String
        let name: String
        let tier: String
        let daily: Int
        let usedToday: Int
        let devices: Int
        let on: Set<String>
        /// Differs from the rest of the group.
        let special: Set<String>
        let ownLimit: Bool
    }

    let open: Bool
    let levers: [Lever]
    let tiers: [Tier]
    let people: [Person]

    init?(_ value: JSONValue) {
        guard !value["tiers"].array.isEmpty else { return nil }
        func names(_ value: JSONValue) -> Set<String> { Set(value.array.map(\.string)) }
        open = value["othersAllowed"].bool
        levers = value["levers"].array.map { Lever(id: $0["key"].string, about: $0["about"].string) }
        tiers = value["tiers"].array.map {
            Tier(id: $0["key"].string, daily: Int($0["dailyLimit"].number ?? 0), on: names($0["on"]), possible: names($0["possible"]))
        }
        people = value["users"].array.map { item in
            Person(
                id: item["id"].string, name: item["name"].string, tier: item["tier"].string, daily: Int(item["dailyLimit"].number ?? 0),
                usedToday: Int(item["usedToday"].number ?? 0), devices: Int(item["devices"].number ?? 0), on: names(item["on"]),
                special: Set(item["overrides"].array.map { $0["lever"].string }), ownLimit: item["ownLimit"] != .null
            )
        }
    }

    func levers(for tier: String) -> [Lever] {
        let possible = tiers.first { $0.id == tier }?.possible ?? []
        return levers.filter { possible.contains($0.id) }
    }
}

/// One change to who may use what.
enum AndyAccessChange {
    case open(Bool)
    case lever(tier: String, lever: String, on: Bool)
    case limit(tier: String, daily: Int)
    case move(person: String, tier: String)
    case own(person: String, lever: String, on: Bool)
    /// Nil goes back to what the group has.
    case daily(person: String, Int?)
    case remove(person: String)

    var request: (method: String, path: String, body: [String: JSONValue]?) {
        switch self {
        case .open(let on): return ("PUT", "lever", ["tier": .string("*"), "lever": .string("others"), "enabled": .bool(on)])
        case .lever(let tier, let lever, let on): return ("PUT", "lever", ["tier": .string(tier), "lever": .string(lever), "enabled": .bool(on)])
        case .limit(let tier, let daily): return ("PUT", "limit", ["tier": .string(tier), "daily": .number(Double(daily))])
        case .move(let person, let tier): return ("PATCH", "users/" + person, ["tier": .string(tier)])
        case .own(let person, let lever, let on):
            return ("PATCH", "users/" + person, ["lever": .object(["name": .string(lever), "enabled": .bool(on)])])
        case .daily(let person, let daily): return ("PATCH", "users/" + person, ["daily": daily.map { .number(Double($0)) } ?? .null])
        case .remove(let person): return ("DELETE", "users/" + person, nil)
        }
    }
}

/// A set of steps to pick from, always with the value that is set now.
enum AndySteps {
    static let requests = [0, 50, 100, 250, 500, 1000, 3000, 10000]
    static let tokens = [10_000_000, 50_000_000, 100_000_000, 250_000_000, 500_000_000, 1_000_000_000]

    static func with(_ now: Int?, _ steps: [Int]) -> [Int] { Array(Set(steps + (now.map { [$0] } ?? []))).sorted() }
}

struct AndyAccessRows: View {
    @EnvironmentObject private var store: AndyStore
    @Binding var access: AndyAccess?
    @State private var name = ""
    @State private var tier = "creator"
    @State private var problem: String?
    @State private var code: (name: String, code: String)?
    @State private var leaving: AndyAccess.Person?
    @State private var busy = false

    var body: some View {
        if let access {
            VStack(alignment: .leading, spacing: 13) {
                Toggle("Let other people in", isOn: Binding(get: { access.open }, set: { change(.open($0)) }))
                    .tint(AndyTheme.toggle).font(.callout).accessibilityIdentifier("andy-access-open")
                ForEach(access.people) { person($0, access) }
                if let code {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(code.code).font(.title2.weight(.semibold)).monospacedDigit().textSelection(.enabled).accessibilityIdentifier("andy-access-code")
                        Text("Pairing code for \(code.name). It works once, within 10 minutes.").font(.footnote).foregroundStyle(AndyTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                HStack(spacing: 10) {
                    TextField("Add someone", text: $name).font(.callout).submitLabel(.done).accessibilityIdentifier("andy-access-name")
                    Picker("Group", selection: $tier) { ForEach(access.tiers) { Text($0.name).tag($0.id) } }.labelsHidden()
                    Button("Add") { add() }.buttonStyle(AndyPill(solid: false))
                        .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty).accessibilityIdentifier("andy-access-add")
                }
                if let problem { Text(problem).font(.footnote).foregroundStyle(AndyTheme.danger).fixedSize(horizontal: false, vertical: true) }
                Rectangle().fill(AndyTheme.hairline).frame(height: 0.7)
                ForEach(access.tiers) { group($0, access) }
            }
            .disabled(busy)
            .confirmationDialog("Remove \(leaving?.name ?? "")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }), titleVisibility: .visible, presenting: leaving) { person in
                Button("Remove", role: .destructive) { change(.remove(person: person.id)) }
            } message: { _ in
                Text("Their devices stop working at once.")
            }
        }
    }

    private func person(_ person: AndyAccess.Person, _ access: AndyAccess) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 13) {
                HStack {
                    Text("Group")
                    Spacer()
                    Picker("Group", selection: Binding(get: { person.tier }, set: { change(.move(person: person.id, tier: $0)) })) {
                        ForEach(access.tiers) { Text($0.name).tag($0.id) }
                    }
                    .labelsHidden()
                }
                HStack {
                    Text("Lookups a day")
                    Spacer()
                    Picker("Lookups a day", selection: Binding(get: { person.ownLimit ? person.daily : -1 }, set: { change(.daily(person: person.id, $0 < 0 ? nil : $0)) })) {
                        Text("Same as group").tag(-1)
                        ForEach(AndySteps.with(person.ownLimit ? person.daily : nil, AndySteps.requests), id: \.self) { Text($0.formatted()).tag($0) }
                    }
                    .labelsHidden()
                }
                ForEach(access.levers(for: person.tier)) { lever in
                    Toggle(isOn: Binding(get: { person.on.contains(lever.id) }, set: { change(.own(person: person.id, lever: lever.id, on: $0)) })) {
                        Text(lever.about)
                        if person.special.contains(lever.id) { Text("Set for this person only").font(.footnote).foregroundStyle(AndyTheme.muted) }
                    }
                    .tint(AndyTheme.toggle)
                }
                HStack(spacing: 10) {
                    Button("New pairing code") { pair(person) }.buttonStyle(AndyPill(solid: false))
                    Button("Remove") { leaving = person }.buttonStyle(AndyPill(solid: false, tint: AndyTheme.danger))
                }
            }
            .font(.callout)
            .padding(.top, 10)
            // The group cuts off what touches its edge, and a switch does.
            .padding(.trailing, 3)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(person.name).font(.callout).foregroundStyle(AndyTheme.text)
                Text("\(person.tier.capitalized), \(person.usedToday.formatted()) of \(person.daily.formatted()) lookups in 24 hours" + (person.devices == 0 ? ", not connected yet" : ""))
                    .font(.footnote).foregroundStyle(AndyTheme.muted)
            }
        }
        .tint(AndyTheme.muted)
        .accessibilityIdentifier("andy-access-person-\(person.id)")
    }

    private func group(_ tier: AndyAccess.Tier, _ access: AndyAccess) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 13) {
                HStack {
                    Text("Lookups a day, each")
                    Spacer()
                    Picker("Lookups a day", selection: Binding(get: { tier.daily }, set: { change(.limit(tier: tier.id, daily: $0)) })) {
                        ForEach(AndySteps.with(tier.daily, AndySteps.requests), id: \.self) { Text($0.formatted()).tag($0) }
                    }
                    .labelsHidden()
                }
                ForEach(access.levers(for: tier.id)) { lever in
                    Toggle(lever.about, isOn: Binding(get: { tier.on.contains(lever.id) }, set: { change(.lever(tier: tier.id, lever: lever.id, on: $0)) }))
                        .tint(AndyTheme.toggle)
                }
            }
            .font(.callout)
            .padding(.top, 10)
            // The group cuts off what touches its edge, and a switch does.
            .padding(.trailing, 3)
        } label: {
            Text("What a \(tier.id) can use").font(.callout).foregroundStyle(AndyTheme.text)
        }
        .tint(AndyTheme.muted)
        .accessibilityIdentifier("andy-access-tier-\(tier.id)")
    }

    /// The switches show what the server holds, so a refused change goes back by itself.
    private func change(_ change: AndyAccessChange) {
        run { access = try await store.changeAccess(change) }
    }

    private func add() {
        let wanted = name.trimmingCharacters(in: .whitespaces)
        run {
            code = (wanted, try await store.invite(name: wanted, tier: tier))
            name = ""
            access = await store.access()
        }
    }

    private func pair(_ person: AndyAccess.Person) {
        run { code = (person.name, try await store.pairingCode(for: person.id)) }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        problem = nil
        Task { @MainActor in
            do { try await work() } catch { problem = (error as? AndyAPIError)?.message ?? "Andy could not change that." }
            busy = false
        }
    }
}
