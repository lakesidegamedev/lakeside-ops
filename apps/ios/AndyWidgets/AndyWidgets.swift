import SwiftUI
import UIKit
import WidgetKit

@main
struct AndyWidgets: WidgetBundle {
    var body: some Widget {
        AndyGlanceWidget()
        AndyTalkWidget()
        AndyJobLiveActivity()
    }
}

struct AndyEntry: TimelineEntry {
    let date: Date
    let outcome: AndyGlance.Outcome

    var glance: AndyGlance { if case .ready(let glance) = outcome { return glance }; return .quiet }
}

struct AndyProvider: TimelineProvider {
    func placeholder(in context: Context) -> AndyEntry { AndyEntry(date: .now, outcome: .ready(.sample)) }

    func getSnapshot(in context: Context, completion: @escaping (AndyEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(AndyEntry(date: .now, outcome: await AndyGlance.fetch())) }
    }

    /// Sooner while something is happening, rarely when it is quiet.
    func getTimeline(in context: Context, completion: @escaping (Timeline<AndyEntry>) -> Void) {
        Task {
            let entry = AndyEntry(date: .now, outcome: await AndyGlance.fetch())
            let busy = entry.glance.waiting + entry.glance.running > 0
            completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(busy ? 15 * 60 : 45 * 60))))
        }
    }
}

struct AndyGlanceWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AndyGlance", provider: AndyProvider()) { entry in
            AndyGlanceView(entry: entry)
        }
        .configurationDisplayName("What Andy is doing")
        .description("What needs you and what is moving.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}

/// One tap from the Lock Screen into a conversation.
struct AndyTalkWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AndyTalk", provider: AndyStillProvider()) { _ in
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "waveform").font(.system(size: 23, weight: .medium))
            }
            .widgetURL(URL(string: "andy://voice"))
            .containerBackground(.clear, for: .widget)
            .accessibilityLabel("Talk to Andy")
        }
        .configurationDisplayName("Talk to Andy")
        .description("Opens Andy already listening.")
        .supportedFamilies([.accessoryCircular])
    }
}

struct AndyStillProvider: TimelineProvider {
    func placeholder(in context: Context) -> AndyEntry { AndyEntry(date: .now, outcome: .ready(.quiet)) }
    func getSnapshot(in context: Context, completion: @escaping (AndyEntry) -> Void) { completion(placeholder(in: context)) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<AndyEntry>) -> Void) {
        completion(Timeline(entries: [placeholder(in: context)], policy: .never))
    }
}

private struct AndyGlanceView: View {
    let entry: AndyEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    private var ink: Color { scheme == .dark ? Color(red: 0.95, green: 0.96, blue: 0.98) : Color(red: 0.07, green: 0.09, blue: 0.16) }
    private let amber = Color(red: 0.85, green: 0.67, blue: 0.53)

    private var headline: String {
        switch entry.outcome {
        case .ready(let glance): return glance.headline
        case .signedOut: return "Open Andy to connect"
        case .unreachable: return "Could not reach Andy"
        }
    }

    var body: some View {
        content
            .containerBackground(for: .widget) {
                LinearGradient(
                    colors: scheme == .dark
                        ? [Color(red: 0.027, green: 0.031, blue: 0.047), Color(red: 0.10, green: 0.125, blue: 0.19)]
                        : [Color(red: 0.98, green: 0.98, blue: 0.985), Color(red: 0.87, green: 0.895, blue: 0.935)],
                    startPoint: .top, endPoint: .bottom
                )
            }
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryInline:
            Text("Andy: \(headline)")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text(headline).font(.headline).lineLimit(1)
                if let item = entry.glance.items.first {
                    Text(item.title).font(.caption).lineLimit(1)
                    Text(item.detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .widgetURL(link(entry.glance.items.first))
        case .systemMedium:
            HStack(spacing: 15) {
                VStack(alignment: .leading, spacing: 0) {
                    orb(64)
                    Spacer(minLength: 4)
                    Text(headline).font(.system(size: 17, weight: .medium)).tracking(-0.3).lineLimit(2).minimumScaleFactor(0.8)
                }
                .frame(width: 104, alignment: .leading)
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(entry.glance.items.prefix(2).enumerated()), id: \.offset) { _, item in
                        Link(destination: link(item)) { row(item) }
                    }
                    Spacer(minLength: 0)
                    HStack(spacing: 8) {
                        Link(destination: URL(string: "andy://new")!) { button("square.and.pencil", "Ask") }
                        Link(destination: URL(string: "andy://voice")!) { button("waveform", "Talk") }
                        if entry.glance.alerts > 0 {
                            Link(destination: URL(string: "andy://alerts")!) { button("exclamationmark.circle", "\(entry.glance.alerts)") }
                        } else {
                            Link(destination: URL(string: "andy://activity")!) { button("checklist", "Work") }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(ink)
        default:
            VStack(alignment: .leading, spacing: 0) {
                orb(58)
                Spacer(minLength: 4)
                Text(headline).font(.system(size: 18, weight: .medium)).tracking(-0.4).lineLimit(2).minimumScaleFactor(0.8)
                if let item = entry.glance.items.first {
                    Text(item.title).font(.footnote).opacity(0.65).lineLimit(1).padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .foregroundStyle(ink)
            .widgetURL(link(entry.glance.items.first))
        }
    }

    private func orb(_ size: CGFloat) -> some View {
        Group {
            if let image = UIImage(named: "orb.png") { Image(uiImage: image).resizable().scaledToFit() } else { Circle().fill(amber) }
        }
        .frame(width: size, height: size)
        .padding(-size * 0.13)
        .accessibilityHidden(true)
    }

    private func row(_ item: AndyGlance.Item) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Circle().fill(item.waiting ? amber : ink.opacity(0.45)).frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 1) {
                Text(item.title).font(.footnote.weight(.semibold)).lineLimit(1)
                Text(item.detail).font(.caption).opacity(0.65).lineLimit(1)
            }
        }
    }

    private func button(_ symbol: String, _ name: String) -> some View {
        Label(name, systemImage: symbol)
            .font(.footnote.weight(.medium))
            .frame(maxWidth: .infinity, minHeight: 34)
            .background(ink.opacity(0.10), in: Capsule())
    }

    private func link(_ item: AndyGlance.Item?) -> URL {
        if let item, !item.threadId.isEmpty, let url = URL(string: "andy://thread/\(item.threadId)") { return url }
        return URL(string: "andy://home")!
    }
}
