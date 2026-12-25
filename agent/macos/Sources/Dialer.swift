import CryptoKit
import Foundation
import Network

/// The device's own identity for multi-device mode (docs/20): an Ed25519 key generated here and a server-issued Device ID.
/// Stored in a 0600 file. The private key never leaves this Mac and is never logged.
struct DeviceIdentity {
    let deviceId: String
    let gateway: URL
    let key: Curve25519.Signing.PrivateKey

    static func defaultPath() -> String {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/RDG/device.json").path
    }

    /// X.509 SubjectPublicKeyInfo for Ed25519: fixed 12-byte prefix followed by the 32 raw key bytes.
    static func spki(_ key: Curve25519.Signing.PrivateKey) -> Data {
        Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]) + key.publicKey.rawRepresentation
    }

    static func load(from path: String) throws -> DeviceIdentity {
        var info = stat()
        guard lstat(path, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid(), (info.st_mode & 0o077) == 0,
              let data = FileManager.default.contents(atPath: path), data.count <= 4096,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = json["deviceId"] as? String, id.range(of: "^dev_[0-9a-f]{24}$", options: .regularExpression) != nil,
              let gateway = (json["gateway"] as? String).flatMap(URL.init(string:)), allowedGateway(gateway),
              let raw = (json["privateKey"] as? String).flatMap({ Data(base64Encoded: $0) }),
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw) else { throw AgentError.identityUnavailable }
        return DeviceIdentity(deviceId: id, gateway: gateway, key: key)
    }

    func save(to path: String) throws {
        let fm = FileManager.default
        guard !fm.fileExists(atPath: path) else { throw AgentError.identityUnavailable }   // never replace an existing identity silently
        try fm.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let json: [String: Any] = ["deviceId": deviceId, "gateway": gateway.absoluteString, "privateKey": key.rawRepresentation.base64EncodedString()]
        guard fm.createFile(atPath: path, contents: try JSONSerialization.data(withJSONObject: json), attributes: [.posixPermissions: 0o600]) else {
            throw AgentError.identityUnavailable
        }
    }

    /// https only, except plain http to loopback for local tests.
    static func allowedGateway(_ url: URL) -> Bool {
        guard let host = url.host, url.user == nil, url.query == nil, url.path.isEmpty || url.path == "/" else { return false }
        return url.scheme == "https" || (url.scheme == "http" && host == "127.0.0.1")
    }

    /// One-time pairing: sends the code and the new public key, stores the identity on success. Fixed outcomes only.
    static func pair(gateway: URL, code: String, path: String) -> Bool {
        guard allowedGateway(gateway), code.range(of: "^[A-Z2-9]{10}$", options: .regularExpression) != nil,
              !FileManager.default.fileExists(atPath: path) else { return false }
        let key = Curve25519.Signing.PrivateKey()
        var request = URLRequest(url: gateway.appendingPathComponent("agent/pair"), timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpShouldHandleCookies = false
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code, "publicKey": spki(key).base64EncodedString()])
        let done = DispatchSemaphore(value: 0)
        var deviceId: String?
        let session = URLSession(configuration: .ephemeral)
        session.dataTask(with: request) { data, response, _ in
            if (response as? HTTPURLResponse)?.statusCode == 201, let data,
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { deviceId = json["deviceId"] as? String }
            done.signal()
        }.resume()
        done.wait()
        guard let deviceId, deviceId.range(of: "^dev_[0-9a-f]{24}$", options: .regularExpression) != nil else { return false }
        return (try? DeviceIdentity(deviceId: deviceId, gateway: gateway, key: key).save(to: path)) != nil
    }
}

/// Dial-out transport: one long-lived WebSocket to the gateway. The device proves its key, sends heartbeats, and serves one
/// controller session at a time on the same socket. A link that stops answering is dropped after a bounded time (Liveness).
/// Reconnects with backoff; nothing received earlier is ever replayed.
final class Dialer {
    private let identity: DeviceIdentity
    private let settings: StreamSettings
    private let queue = DispatchQueue(label: "rdg.dialer")
    private var connection: NWConnection?
    private var session: Session?
    private var verified = false
    private var heartbeat: DispatchSourceTimer?
    private let livenessTemplate: Liveness
    private var liveness: Liveness
    private var livenessTimer: DispatchSourceTimer?
    /// Load readings (docs/08) run on their own queue: they must never delay input, liveness or the end of a session.
    private let metricsQueue = DispatchQueue(label: "rdg.metrics", qos: .utility)
    private let sampler = MetricsSampler()
    private var metricsTimer: DispatchSourceTimer?
    private var pings: UInt32 = 0
    private var attempt = 0
    private var generation = 0

    init(identity: DeviceIdentity, settings: StreamSettings, liveness: Liveness = Liveness()) {
        self.identity = identity; self.settings = settings; livenessTemplate = liveness; self.liveness = liveness
    }

    func start() { queue.async { self.connect() } }

    private func connect() {
        generation += 1
        let current = generation
        let websocket = NWProtocolWebSocket.Options()
        websocket.autoReplyPing = true
        websocket.maximumMessageSize = 64 * 1024
        websocket.setSubprotocols(["rdg-device.v1"])
        // Network.framework omits a non-default port from Host; HTTP requires it, and the gateway compares Host with its origin.
        if let host = identity.gateway.host, let port = identity.gateway.port { websocket.setAdditionalHeaders([("Host", "\(host):\(port)")]) }
        let secure = identity.gateway.scheme == "https"
        let parameters: NWParameters = secure ? .tls : .tcp
        parameters.defaultProtocolStack.applicationProtocols.insert(websocket, at: 0)
        var components = URLComponents(url: identity.gateway, resolvingAgainstBaseURL: false)!
        components.scheme = secure ? "wss" : "ws"
        components.path = "/agent/connect"
        let connection = NWConnection(to: .url(components.url!), using: parameters)
        self.connection = connection
        verified = false
        connection.stateUpdateHandler = { [weak self] state in
            guard let self, current == self.generation else { return }
            switch state {
            case .ready:
                self.send(["t": "hello", "deviceId": self.identity.deviceId])
                self.receive(connection, current)
                // The gateway closes an unfinished handshake after 5 s; do not wait longer for it.
                self.queue.asyncAfter(deadline: .now() + 8) { if current == self.generation, !self.verified { self.lost("HANDSHAKE_TIMEOUT") } }
            case .failed, .cancelled: self.lost("TRANSPORT_FAILED")
            case .waiting(let error): log("gateway not reachable: \(error)"); self.lost("GATEWAY_UNREACHABLE")
            default: break
            }
        }
        connection.start(queue: queue)
    }

    private func receive(_ connection: NWConnection, _ current: Int) {
        connection.receiveMessage { [weak self] data, context, _, error in
            guard let self, current == self.generation else { return }
            if error != nil { self.lost("TRANSPORT_FAILED"); return }
            let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            if metadata?.opcode == .close { self.lost("GATEWAY_CLOSED"); return }
            self.liveness.received()
            if metadata?.opcode == .text, let data, let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                self.handle(message)
            }
            if current == self.generation { self.receive(connection, current) }
        }
    }

    private func handle(_ message: [String: Any]) {
        let type = message["t"] as? String
        if !verified {
            switch type {
            case "challenge":
                guard let nonce = (message["nonce"] as? String).flatMap({ Data(base64Encoded: $0) }), nonce.count == 24,
                      let signature = try? identity.key.signature(for: nonce) else { lost("HANDSHAKE_FAILED"); return }
                send(["t": "proof", "signature": signature.base64EncodedString()])
            case "ready":
                verified = true; attempt = 0
                log("connected to gateway as a registered device")
                let timer = DispatchSource.makeTimerSource(queue: queue)
                timer.schedule(deadline: .now() + 10, repeating: 10)
                timer.setEventHandler { [weak self] in self?.send(["t": "heartbeat"]) }
                timer.resume(); heartbeat = timer
                startLiveness()
                // Sent only to a gateway that says it accepts them: an older one closes the link on an unknown message.
                if (message["metrics"] as? NSNumber)?.intValue == 1 { startMetrics() }
            default: lost("HANDSHAKE_FAILED")
            }
            return
        }
        switch type {
        case "hello":
            // A controller session starts. The gateway grants one at a time; a second hello is a protocol violation.
            guard session == nil, let connection else { lost("PROTOCOL"); return }
            let send = SessionLink.senders(connection)
            let started = Session(link: SessionLink(sendText: send.text, sendBinary: send.binary, close: {}), queue: queue, token: nil,
                                  settings: settings) { [weak self] ended in
                // The session ended on this side (capture stopped, a failure, a timeout) while the gateway still holds it. Drop
                // the link so the gateway frees the device and tells the browser, exactly as a listening agent closes its socket.
                guard let self, self.session === ended else { return }
                self.session = nil
                self.lost("SESSION_ENDED")
            }
            session = started
            started.start()
            started.handle(message)
        case "end":
            // Release every key and stop capture first, then confirm; the gateway discards anything sent in between.
            let ending = session; session = nil   // cleared first: this end is the gateway's, not a local one
            ending?.end("ENDED_BY_GATEWAY")
            send(["t": "ended"])
        default:
            session?.handle(message)   // input with no session is ignored, never queued
        }
    }

    /// The first reading only sets the CPU baseline; the first message follows 2 s later, then one every 10 s.
    private func startMetrics() {
        let current = generation, sampler = sampler
        metricsQueue.async { sampler.reset(); _ = sampler.sample() }
        let timer = DispatchSource.makeTimerSource(queue: metricsQueue)
        timer.schedule(deadline: .now() + 2, repeating: 10, leeway: .seconds(1))
        timer.setEventHandler { [weak self] in
            let message = sampler.sample().message
            self?.queue.async {
                guard let self, current == self.generation, self.verified else { return }   // never on a later link
                self.send(message)
            }
        }
        timer.resume(); metricsTimer = timer
    }

    private func startLiveness() {
        liveness = livenessTemplate
        let timer = DispatchSource.makeTimerSource(queue: queue)
        let tick = min(1, liveness.interval / 2)
        timer.schedule(deadline: .now(), repeating: tick)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            switch self.liveness.tick(now: Double(DispatchTime.now().uptimeNanoseconds) / 1e9) {
            case .wait: break
            case .ping: self.ping()
            case .dead: self.lost("LIVENESS_TIMEOUT")
            }
        }
        timer.resume(); livenessTimer = timer
    }

    private func ping() {
        guard let connection else { return }
        let current = generation
        let metadata = NWProtocolWebSocket.Metadata(opcode: .ping)
        metadata.setPongHandler(queue) { [weak self] error in
            if error == nil, let self, current == self.generation { self.liveness.received() }
        }
        pings &+= 1
        let context = NWConnection.ContentContext(identifier: "ping", metadata: [metadata])
        connection.send(content: withUnsafeBytes(of: pings.bigEndian) { Data($0) }, contentContext: context, isComplete: true, completion: .idempotent)
    }

    private func send(_ json: [String: Any]) {
        guard let connection, let data = try? JSONSerialization.data(withJSONObject: json) else { return }
        let context = NWConnection.ContentContext(identifier: "text", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        connection.send(content: data, contentContext: context, isComplete: true, completion: .idempotent)
    }

    /// Connection gone: end the session (releases keys), then retry with exponential backoff and jitter.
    private func lost(_ reason: String) {
        generation += 1
        heartbeat?.cancel(); heartbeat = nil
        livenessTimer?.cancel(); livenessTimer = nil
        metricsTimer?.cancel(); metricsTimer = nil
        let ending = session; session = nil
        ending?.end(reason)
        connection?.stateUpdateHandler = nil
        connection?.cancel(); connection = nil
        verified = false
        attempt = min(attempt + 1, 6)
        let delay = min(60.0, pow(2.0, Double(attempt))) * Double.random(in: 0.7...1.3)
        log("gateway link down (\(reason)); retrying in \(Int(delay)) s")
        queue.asyncAfter(deadline: .now() + delay) { [weak self] in self?.connect() }
    }
}
