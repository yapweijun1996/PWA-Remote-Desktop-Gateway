// Test-only executable: the real Dialer and Liveness with a stand-in session. No capture or input code is linked, and the
// identity is generated in memory, so it needs no permission and reads or writes no file. Built by dialer-liveness.mjs.
import CryptoKit
import Foundation
import Network

enum AgentError: Error { case identityUnavailable }
struct StreamSettings {}
func log(_ message: String) { FileHandle.standardError.write(Data("rdg-agent: \(message)\n".utf8)) }
struct SessionLink {
    let sendText: (Data, ((Error?) -> Void)?) -> Void
    let sendBinary: (Data, @escaping (Error?) -> Void) -> Void
    let close: () -> Void
    static func senders(_ connection: NWConnection) -> (text: (Data, ((Error?) -> Void)?) -> Void, binary: (Data, @escaping (Error?) -> Void) -> Void) {
        ({ _, _ in }, { _, _ in })
    }
}
/// Records what the dialer does to a session; the real one releases every key and button when it ends.
final class Session {
    init(link: SessionLink, queue: DispatchQueue, token: Data?, settings: StreamSettings, onEnd: @escaping (Session) -> Void) {}
    func start() { log("stub session started") }
    func handle(_ message: [String: Any]) { log("stub session got \(message["t"] as? String ?? "?")") }
    func end(_ reason: String) { log("stub session released: \(reason)") }
}

@main struct Harness {
    /// Fake clock: drives Liveness without waiting.
    static func unit() {
        func check(_ condition: Bool, _ what: String) { if !condition { log("FAIL \(what)"); exit(1) } }
        var healthy = Liveness()
        var pings = 0
        for second in 0..<3600 {
            let action = healthy.tick(now: Double(second))
            check(action != .dead, "an answered idle link stays up (\(second) s)")
            if action == .ping { pings += 1; healthy.received() }
        }
        check(pings == 720, "one ping every 5 s")
        var silent = Liveness()
        check(silent.tick(now: 100) == .ping, "first tick pings")
        check(silent.tick(now: 105) == .ping && silent.tick(now: 110) == .ping, "keeps asking")
        check(silent.tick(now: 114.9) == .wait, "not dead before the deadline")
        check(silent.tick(now: 115) == .dead, "dead 15 s after the oldest unanswered ping")
        var late = Liveness()
        check(late.tick(now: 0) == .ping, "ping")
        late.received()
        check(late.tick(now: 500) == .ping, "a late timer asks before it judges")
        check(late.tick(now: 514) != .dead, "and allows the full deadline")
        var recovered = Liveness()
        _ = recovered.tick(now: 0); _ = recovered.tick(now: 10); recovered.received()
        check(recovered.tick(now: 16) == .ping && recovered.tick(now: 30) != .dead, "one answer restarts the deadline")
        log("unit ok")
    }

    static func main() {
        guard CommandLine.arguments.count == 2, let url = URL(string: CommandLine.arguments[1]) else { unit(); return }
        precondition(url.scheme == "http" && url.host == "127.0.0.1", "loopback only")
        let identity = DeviceIdentity(deviceId: "dev_" + String(repeating: "0", count: 24), gateway: url, key: Curve25519.Signing.PrivateKey())
        let dialer = Dialer(identity: identity, settings: StreamSettings(), liveness: Liveness(interval: 0.5, timeout: 1.5))
        dialer.start()
        withExtendedLifetime(dialer) { dispatchMain() }
    }
}
