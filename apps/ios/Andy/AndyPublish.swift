import Combine
import SwiftUI

/// Like `@Published`, but silent when the new value equals the old one. Every
/// view that watches the owner is redrawn on each announcement, and the regular
/// refresh mostly brings back what is already on screen.
@propertyWrapper
struct AndyChanged<Value: Equatable> {
    private var held: Value

    init(wrappedValue: Value) { held = wrappedValue }

    @available(*, unavailable, message: "Only for properties of an observable class.")
    var wrappedValue: Value {
        get { fatalError() }
        set { fatalError() }
    }

    static subscript<Owner: ObservableObject>(
        _enclosingInstance owner: Owner,
        wrapped wrappedKeyPath: ReferenceWritableKeyPath<Owner, Value>,
        storage storageKeyPath: ReferenceWritableKeyPath<Owner, AndyChanged<Value>>
    ) -> Value where Owner.ObjectWillChangePublisher == ObservableObjectPublisher {
        get { owner[keyPath: storageKeyPath].held }
        set {
            guard owner[keyPath: storageKeyPath].held != newValue else { return }
            owner.objectWillChange.send()
            owner[keyPath: storageKeyPath].held = newValue
        }
    }
}

/// How long to wait before looking for news again. Every quiet look doubles the
/// wait, up to a limit, and any news brings it straight back.
struct AndyPollPace {
    static let quick: TimeInterval = 20
    static let slowest: TimeInterval = 90
    private(set) var wait = quick

    mutating func heard(news: Bool) {
        wait = news ? Self.quick : min(Self.slowest, wait * 2)
    }
}

/// The words of one reply while they are still arriving. Only the row showing
/// that reply watches this, so a new word redraws nothing else.
@MainActor
final class AndyLiveText: ObservableObject {
    @Published private(set) var text: String

    init(_ text: String) { self.text = text }

    func show(_ next: String) {
        if next != text { text = next }
    }
}
