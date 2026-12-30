import SwiftUI

/// Under a message that has not reached Andy yet.
struct AndyWaitingNote: View {
    let message: AndyMessage
    let store: AndyStore

    var body: some View {
        Menu {
            Button("Send now", systemImage: "arrow.up") { store.sendWaiting() }
            Button("Take back", systemImage: "arrow.uturn.backward") { store.takeBack(message.id) }
        } label: {
            Label("Waiting to send", systemImage: "clock")
                .font(.footnote)
                .foregroundStyle(AndyTheme.muted)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
        }
        .accessibilityHint("Goes by itself once Andy can be reached")
        .accessibilityIdentifier("andy-waiting-to-send")
    }
}
