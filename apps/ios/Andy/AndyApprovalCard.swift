import SwiftUI

/// The exact step Andy wants to take, in one glance: what, why, and two
/// buttons. Everything else sits behind Details.
struct AndyApprovalCard: View {
    @EnvironmentObject private var store: AndyStore
    let approval: AndyApproval
    var compact = false

    @State private var choosing: String?
    @State private var failure: String?
    @State private var details = false

    private var smart: AndyApprovalPresentation { approval.smart }
    private var expired: Bool { approval.expiresAt.map { $0 <= Date() } ?? false }
    private var choices: [AndyApprovalChoice] {
        approval.choices.filter { $0.style == .primary } + approval.choices.filter { $0.style != .primary }
    }

    var body: some View {
        if approval.status == .pending { pending } else { settled }
    }

    private var pending: some View {
        VStack(alignment: .leading, spacing: 13) {
            VStack(alignment: .leading, spacing: 5) {
                Text(smart.kindLabel).font(.footnote.weight(.medium)).foregroundStyle(AndyTheme.warning)
                Text(smart.headline).font(.title3.weight(.semibold)).tracking(-0.3).fixedSize(horizontal: false, vertical: true)
                if !approval.summary.isEmpty {
                    Text(approval.summary).font(.subheadline).foregroundStyle(AndyTheme.muted)
                        .lineLimit(compact ? 3 : nil).fixedSize(horizontal: false, vertical: true)
                }
            }
            if expired {
                Text("This expired. Ask Andy to prepare it again.").font(.footnote).foregroundStyle(AndyTheme.danger)
            } else if approval.question, choices.isEmpty {
                Button("Open the chat") {
                    AndyHaptics.light()
                    store.panel = nil
                    store.openThread(approval.threadID)
                }
                .buttonStyle(AndyPill(wide: true))
                .accessibilityIdentifier("andy-approval-open")
            } else {
                let layout = choices.count <= 2 ? AnyLayout(HStackLayout(spacing: 9)) : AnyLayout(VStackLayout(spacing: 9))
                layout {
                    ForEach(choices) { choice in button(choice) }
                }
            }
            if let failure {
                Text(failure).font(.footnote).foregroundStyle(AndyTheme.danger).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("andy-approval-error")
            }
            if details {
                VStack(alignment: .leading, spacing: 7) {
                    if let target = approval.targetLabel, !target.isEmpty {
                        if let url = approval.targetURL { Link(target, destination: url).foregroundStyle(AndyTheme.text) } else { Text(target) }
                    }
                    Text(smart.safetyLine).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                    if let expires = approval.expiresAt, !expired {
                        Text("Expires \(expires.formatted(date: .omitted, time: .shortened))").foregroundStyle(AndyTheme.muted)
                    }
                }
                .font(.footnote)
            }
            HStack(spacing: 20) {
                Button(details ? "Hide details" : "Details") { withAnimation(AndyMotion.quick) { details.toggle() } }
                    .accessibilityIdentifier("andy-approval-details")
                Button(approval.question ? "Answer in your own words" : "Ask about it") { store.askAndy(inMain: true, prompt: "About the approval \"\(smart.headline)\": ") }
                    .accessibilityIdentifier("andy-approval-ask")
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(AndyTheme.muted)
            .buttonStyle(AndyPress())
            .frame(minHeight: 28)
            if let board = store.board, let item = board.decisions.first(where: { $0.id == approval.id }) { AndyShownIn(board: board, item: item) }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .andyCard(radius: 28)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("andy-approval-card")
    }

    private var settled: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: approval.status == .approved ? "checkmark" : approval.status == .rejected ? "xmark" : "minus")
                .font(.system(size: 11, weight: .semibold)).foregroundStyle(approval.status.color).frame(width: 16)
            Text("\(approval.status.title): \(smart.headline)").font(.footnote).foregroundStyle(AndyTheme.muted).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("andy-approval-status")
        }
    }

    private func button(_ choice: AndyApprovalChoice) -> some View {
        Button { respond(choice) } label: {
            if choosing == choice.id {
                ProgressView().tint(choice.style == .primary ? AndyTheme.onPrimary : AndyTheme.text)
            } else {
                Text(label(choice))
            }
        }
        .buttonStyle(AndyPill(solid: choice.style == .primary, wide: true))
        .disabled(choosing != nil)
        .accessibilityIdentifier("andy-approval-\(choice.id)")
        .accessibilityHint("Applies only to the step shown.")
    }

    private func label(_ choice: AndyApprovalChoice) -> String {
        let plain = choice.label.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowered = plain.lowercased()
        if choice.style == .primary, ["", "approve", "allow"].contains(lowered) { return smart.primaryActionLabel }
        if choice.style == .destructive, ["", "reject", "deny"].contains(lowered) { return "Not now" }
        return plain.isEmpty ? "Continue" : plain
    }

    private func respond(_ choice: AndyApprovalChoice) {
        guard choosing == nil, !expired else { return }
        AndyHaptics.medium()
        choosing = choice.id
        failure = nil
        Task { @MainActor in
            let saved = await store.respond(approvalID: approval.id, choiceID: choice.id)
            choosing = nil
            if saved { AndyHaptics.success() } else { failure = store.lastError ?? "Could not save that. Try again." }
        }
    }
}

/// One approval on its own, for steps that have no chat to open.
struct AndyReviewSheet: View {
    @EnvironmentObject private var store: AndyStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                AndySheetHeader(title: "Review")
                if let run = store.reviewedRun, let approval = run.approval {
                    AndyApprovalCard(approval: approval)
                    if approval.status != .pending { AndyStepList(steps: run.progress, collapsed: 4) }
                    if let error = run.errorMessage, !error.isEmpty {
                        Text(error).font(.footnote).foregroundStyle(AndyTheme.danger).fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    Text("This is already settled.").font(.subheadline).foregroundStyle(AndyTheme.muted)
                }
            }
            .padding(16)
        }
        .presentationDetents([.medium, .large])
    }
}
