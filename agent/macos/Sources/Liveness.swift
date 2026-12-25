import Foundation

/// Inbound deadline for the dial-out link. The gateway sends nothing of its own while a device is idle, so the agent asks
/// with a WebSocket ping (RFC 6455 obliges any server to answer) and expects something back. In a session a slow viewer can
/// delay the pong past the deadline; the gateway's `alive` receipt covers that.
/// The deadline counts from the oldest unanswered ping, not from the last message: a late timer (App Nap, sleep) delays the
/// ping and therefore never condemns a healthy link. Pure logic with the time passed in, so a fake clock can drive it.
struct Liveness {
    enum Action: Equatable { case wait, ping, dead }
    let interval: TimeInterval
    let timeout: TimeInterval
    private var lastPing: TimeInterval?
    private var unansweredSince: TimeInterval?

    /// Worst case from a silent drop to `dead`: interval + timeout, plus one tick.
    init(interval: TimeInterval = 5, timeout: TimeInterval = 15) { self.interval = interval; self.timeout = timeout }

    /// Anything received from the peer: a pong or any message.
    mutating func received() { unansweredSince = nil }

    mutating func tick(now: TimeInterval) -> Action {
        if let since = unansweredSince, now - since >= timeout { return .dead }
        if let last = lastPing, now - last < interval { return .wait }
        lastPing = now
        if unansweredSince == nil { unansweredSince = now }
        return .ping
    }
}
