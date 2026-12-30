import ActivityKit
import Foundation

/// One job of Andy's as a Live Activity.
struct AndyJobAttributes: ActivityAttributes {
    typealias ContentState = AndyJobState

    let runID: String
    let threadID: String
    /// Seconds since 1970.
    let startedAt: Double

    var link: URL { URL(string: "andy://thread/" + threadID) ?? URL(string: "andy://home")! }
}
