# V1 spike — reverse-connection relay (Node prototype)

**PROTOTYPE, not a production adapter.** Proves the routing and security rules of docs/20 (V1-a) without touching the Java gateway, a host, the Tunnel or an Access policy.
It cannot prove the Java relay works; a Java change is a later step.

Covers: pairing code (hashed, single use, expiring, bound to subject, rate limited), device key-pair authentication by signed nonce,
Device ID routing with per-user authorization, cross-device isolation under concurrency, revoke (closes live sessions, refuses reconnect),
heartbeat-derived status (`UNKNOWN`/`ONLINE`/`OFFLINE`, never fabricated), no queued input after reconnect.

Transport is an abstract `Channel` (`send`, `onMessage`, `onClose`, `close`) so the same rules can be mounted on `wss` later.
Run: `node --test spike/v1-relay/*.test.mjs`
