import ActivityKit
import SwiftUI
import UIKit
import WidgetKit

/// A job on the Lock Screen and in the Dynamic Island. When the phone has not
/// heard from Andy for a while it says so instead of showing old work as current.
struct AndyJobLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AndyJobAttributes.self) { context in
            AndyJobLockScreen(job: context.attributes, state: context.state, stale: context.isStale)
                .activityBackgroundTint(Color(red: 0.04, green: 0.05, blue: 0.075).opacity(0.92))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(context.attributes.link)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    AndyJobMark(phase: state.phase, stale: context.isStale, size: 34).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    AndyJobClock(job: context.attributes, state: state, stale: context.isStale)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(.trailing, 4)
                        .padding(.top, 8)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(state.title).font(.headline).lineLimit(1).padding(.top, 5)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    AndyJobWords(state: state, stale: context.isStale).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6)
                }
            } compactLeading: {
                AndyJobMark(phase: state.phase, stale: context.isStale, size: 22)
            } compactTrailing: {
                if state.phase == .working, !context.isStale {
                    AndyJobClock(job: context.attributes, state: state, stale: false).font(.caption2).frame(maxWidth: 44)
                } else {
                    Image(systemName: context.isStale ? "clock" : state.phase.symbol)
                        .font(.caption.weight(.bold))
                        .foregroundStyle(AndyJobColors.tint(state.phase, stale: context.isStale))
                        .accessibilityLabel(context.isStale ? "Not up to date" : state.phase.words)
                }
            } minimal: {
                AndyJobMark(phase: state.phase, stale: context.isStale, size: 22)
            }
            .widgetURL(context.attributes.link)
        }
    }
}

private enum AndyJobColors {
    static let amber = Color(red: 0.85, green: 0.67, blue: 0.53)
    static let green = Color(red: 0.58, green: 0.79, blue: 0.70)
    static let red = Color(red: 0.89, green: 0.61, blue: 0.60)
    static let cool = Color(red: 0.76, green: 0.82, blue: 0.88)

    static func tint(_ phase: AndyJobPhase, stale: Bool) -> Color {
        if stale { return .gray }
        switch phase {
        case .waiting: return amber
        case .done: return green
        case .failed: return red
        case .working, .stopped: return cool
        }
    }
}

private struct AndyJobLockScreen: View {
    let job: AndyJobAttributes
    let state: AndyJobState
    let stale: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 13) {
            AndyJobMark(phase: state.phase, stale: stale, size: 42)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(state.title).font(.headline).lineLimit(1)
                    Spacer(minLength: 6)
                    AndyJobClock(job: job, state: state, stale: stale).font(.footnote).foregroundStyle(.secondary)
                }
                AndyJobWords(state: state, stale: stale)
            }
        }
        .foregroundStyle(.white)
        .padding(16)
    }
}

/// What he is doing, or how it stands.
private struct AndyJobWords: View {
    let state: AndyJobState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if stale {
                Text("Open Andy to see how it is going").font(.subheadline.weight(.semibold))
                if !state.line.isEmpty { Text("Before: " + state.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
            } else {
                if state.phase != .working {
                    Text(state.phase.words).font(.subheadline.weight(.semibold)).foregroundStyle(AndyJobColors.tint(state.phase, stale: false))
                }
                if !state.line.isEmpty {
                    Text(state.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
            }
        }
        .multilineTextAlignment(.leading)
    }
}

/// Runs while he works. It stands still when the work is over, and gives the time of the last news when that is old.
private struct AndyJobClock: View {
    let job: AndyJobAttributes
    let state: AndyJobState
    let stale: Bool

    private var start: Date { Date(timeIntervalSince1970: job.startedAt) }

    var body: some View {
        Group {
            if stale {
                Text(Date(timeIntervalSince1970: state.heardAt), style: .time)
            } else if let ended = state.endedAt {
                Text(length(max(0, ended - job.startedAt)))
            } else {
                Text(timerInterval: start...start.addingTimeInterval(12 * 3600), countsDown: false).frame(maxWidth: 62)
            }
        }
        .monospacedDigit()
        .multilineTextAlignment(.trailing)
        .lineLimit(1)
    }

    private func length(_ seconds: Double) -> String {
        let total = Int(seconds)
        if total < 60 { return "\(total) s" }
        return total < 3600 ? "\(total / 60) min" : "\(total / 3600) h \(total % 3600 / 60) min"
    }
}

private struct AndyJobMark: View {
    /// The system refuses pictures larger than the place they are shown in, so this one is small.
    private static let orb: UIImage? = UIImage(named: "orb.png")?
        .preparingThumbnail(of: CGSize(width: 126, height: 126))?.cgImage
        .map { UIImage(cgImage: $0, scale: 3, orientation: .up) }

    let phase: AndyJobPhase
    let stale: Bool
    let size: CGFloat

    var body: some View {
        ZStack {
            if phase == .working || stale, let orb = Self.orb {
                Image(uiImage: orb).resizable().scaledToFit().padding(-size * 0.13).opacity(stale ? 0.5 : 1)
            } else {
                Circle().fill(AndyJobColors.tint(phase, stale: stale).opacity(0.22))
                Image(systemName: phase.symbol).font(.system(size: size * 0.42, weight: .bold)).foregroundStyle(AndyJobColors.tint(phase, stale: stale))
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(stale ? "Andy, not up to date" : "Andy, " + phase.words)
    }
}
