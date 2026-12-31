import ActivityKit
import SwiftUI
import UIKit
import WidgetKit

/// A job on the Lock Screen and in the Dynamic Island. Shows job kind, live
/// step progress, sibling count, waiting urgency, and honest staleness.
struct AndyJobLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AndyJobAttributes.self) { context in
            AndyJobLockScreen(job: context.attributes, state: context.state, stale: context.isStale)
                .activityBackgroundTint(Color(red: 0.04, green: 0.05, blue: 0.075).opacity(0.94))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(context.attributes.link)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    AndyJobMark(phase: state.phase, kind: state.effectiveKind, stale: context.isStale, size: 36)
                        .padding(.leading, 4)
                        .padding(.top, 2)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    VStack(alignment: .trailing, spacing: 3) {
                        AndyJobClock(job: context.attributes, state: state, stale: context.isStale)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary)
                        if let extra = state.otherActive, extra > 0, !context.isStale {
                            Text("+\(extra) more")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AndyJobColors.tint(state.phase, stale: false))
                        }
                    }
                    .padding(.trailing, 4)
                    .padding(.top, 6)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(state.title)
                            .font(.headline)
                            .lineLimit(1)
                        Text(context.isStale ? "Not up to date" : state.effectiveKind.label + " · " + state.phase.words)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(AndyJobColors.tint(state.phase, stale: context.isStale))
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 2)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 7) {
                        if let fraction = state.progressFraction, !context.isStale {
                            AndyJobProgressBar(
                                fraction: fraction,
                                step: state.step,
                                total: state.totalSteps,
                                tint: AndyJobColors.tint(state.phase, stale: false)
                            )
                        }
                        AndyJobWords(state: state, stale: context.isStale, showPhase: false)
                        if state.phase == .waiting && !context.isStale {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.up.right.circle.fill")
                                Text("Tap to answer")
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyJobColors.amber)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 6)
                    .padding(.bottom, 4)
                }
            } compactLeading: {
                AndyJobMark(phase: state.phase, kind: state.effectiveKind, stale: context.isStale, size: 22)
            } compactTrailing: {
                if state.phase == .working, !context.isStale {
                    if let fraction = state.progressFraction {
                        Gauge(value: fraction) { EmptyView() }
                            .gaugeStyle(.accessoryCircularCapacity)
                            .tint(AndyJobColors.cool)
                            .frame(width: 22, height: 22)
                    } else {
                        AndyJobClock(job: context.attributes, state: state, stale: false)
                            .font(.caption2.weight(.semibold))
                            .frame(maxWidth: 44)
                    }
                } else {
                    Image(systemName: context.isStale ? "clock" : state.phase.symbol)
                        .font(.caption.weight(.bold))
                        .foregroundStyle(AndyJobColors.tint(state.phase, stale: context.isStale))
                        .accessibilityLabel(context.isStale ? "Not up to date" : state.phase.words)
                }
            } minimal: {
                AndyJobMark(phase: state.phase, kind: state.effectiveKind, stale: context.isStale, size: 22)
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

    private var accent: Color { AndyJobColors.tint(state.phase, stale: stale) }

    var body: some View {
        HStack(alignment: .top, spacing: 13) {
            AndyJobMark(phase: state.phase, kind: state.effectiveKind, stale: stale, size: 42)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(state.title)
                        .font(.headline)
                        .lineLimit(1)
                    if let extra = state.otherActive, extra > 0, !stale {
                        Text("+\(extra)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(accent)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(accent.opacity(0.18), in: Capsule())
                    }
                    Spacer(minLength: 4)
                    AndyJobClock(job: job, state: state, stale: stale)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                }

                AndyJobWords(state: state, stale: stale, showPhase: true)

                if let fraction = state.progressFraction, !stale {
                    AndyJobProgressBar(
                        fraction: fraction,
                        step: state.step,
                        total: state.totalSteps,
                        tint: accent
                    )
                }
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }
}

private struct AndyJobProgressBar: View {
    let fraction: Double
    let step: Int?
    let total: Int?
    let tint: Color

    var body: some View {
        HStack(spacing: 8) {
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.14))
                    Capsule()
                        .fill(tint)
                        .frame(width: max(6, geo.size.width * min(1, max(0, fraction))))
                }
            }
            .frame(height: 5)
            if let step, let total, total >= 2 {
                Text("\(step)/\(total)")
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }
}

/// What he is doing, or how it stands.
private struct AndyJobWords: View {
    let state: AndyJobState
    let stale: Bool
    let showPhase: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if stale {
                Text("Open Andy to see how it is going")
                    .font(.subheadline.weight(.semibold))
                if !state.line.isEmpty {
                    Text("Last: " + state.line)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            } else {
                if showPhase {
                    HStack(spacing: 6) {
                        Text(state.effectiveKind.label)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text("·")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(state.phase.words)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AndyJobColors.tint(state.phase, stale: false))
                    }
                }
                if !state.line.isEmpty {
                    Text(state.line)
                        .font(.subheadline)
                        .foregroundStyle(state.phase == .waiting ? .white.opacity(0.92) : .secondary)
                        .lineLimit(2)
                }
            }
        }
        .multilineTextAlignment(.leading)
    }
}

/// Runs while he works. It stands still when the work is over, and gives the time
/// of the last news when that is old.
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
                Text(timerInterval: start...start.addingTimeInterval(12 * 3600), countsDown: false)
                    .frame(maxWidth: 62)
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
    let kind: AndyJobKind
    let stale: Bool
    let size: CGFloat

    var body: some View {
        let tint = AndyJobColors.tint(phase, stale: stale)
        ZStack {
            if (phase == .working && kind == .work) || stale, let orb = Self.orb {
                Image(uiImage: orb)
                    .resizable()
                    .scaledToFit()
                    .padding(-size * 0.13)
                    .opacity(stale ? 0.45 : 1)
            } else {
                Circle().fill(tint.opacity(phase == .waiting ? 0.28 : 0.20))
                if phase == .waiting && !stale {
                    Circle().strokeBorder(tint.opacity(0.65), lineWidth: 1.4)
                }
                Image(systemName: phase == .working ? kind.symbol : phase.symbol)
                    .font(.system(size: size * 0.42, weight: .bold))
                    .foregroundStyle(tint)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(stale ? "Andy, not up to date" : "Andy, \(kind.label), \(phase.words)")
    }
}
