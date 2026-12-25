# 08 · API, sessions and data contracts

`contracts/openapi.yaml` defines the project's own HTTP API, not an existing Apache Guacamole REST API. The Agent must implement it. All operations are same-origin per node; JSON errors expose bounded reason codes and a nonsecret audit ID, not upstream passwords or stack traces.

## Data model
- Node configuration: stable ID, display label, hostname, local target ID and internal upstream address/credential reference. The browser receives a public projection, never upstream/credential fields.
- App session: opaque random identifier stored server-side, validated Access identity reference, creation time, Access expiry ceiling, app absolute expiry, revocation status and active tunnel handles. Cookie contains only the identifier.
- Connect intent: cryptographically random non-bearer ID, owner/app-session binding, node/target, requested mode/profile, created/expiry/consumed timestamps. TTL 30 seconds (design default), atomic consume. Intent is not a reusable Guacamole token.
- Tunnel: app session, intent, upstream handle, mode, input-idle deadline, absolute deadline, state. In-memory is adequate for a one-process pilot; process restart terminates sessions. Multi-replica support is out of scope until atomic state and control-lease coordination exist.
- Preferences: nonsecret keyboard profile and UI choices only. Store locally or in sanitized SQLite; never persist frame/clipboard/input buffers.
- Audit: bounded metadata without keyboard/clipboard/token contents; see [Audit records](#audit-records).

## Bootstrap and auth
`POST /api/session/bootstrap` requires a valid edge assertion and exact allowed Origin. It validates the owner identity, rotates/creates the host-only app session cookie and returns a CSRF token plus public identity/node projection. Do not reflect the raw assertion. Reusing a current session requires its identity to match; logout invalidates its handles. The initial bootstrap does not yet require an existing app CSRF token, so exact Origin, Host, content type and trusted JWT checks are mandatory.

Every subsequent API and WebSocket operation revalidates the trusted edge identity and app-session binding. State-changing APIs require CSRF. Bootstrap and API responses use `Cache-Control: no-store`. Reauthentication must not extend a tunnel's lifetime silently; start a fresh authorized tunnel after the old one ends.

## Connection workflow
1. List public device projection (`GET /api/devices`); remote-node bookmarks carry UNKNOWN status. The local device has `targetOs` (`macos` or `linux`), taken from `localDevice.targetOS` (`macOS` or `Linux`) in the server's device file. With `RDG_HOST_METRICS_ENABLED=true` (default off, Linux only) the local device also has `metrics`, in the same form as a registered device below, for the computer the gateway runs on. Turn it on only when that computer is also the desktop: a gateway in Docker on a Mac would report the hidden Linux guest. The gateway samples every 5 s and keeps only the last sample, in memory; `metrics` is `null` when it is older than 30 s, and `gpu` is always `null`.
2. `POST /api/connect-intents` with allowed `deviceId`, `mode`, `keyboardProfile`, and optional `displayQuality` (`low`, `balanced`, `clear`; omission defaults to `balanced`). Null, invalid types/values and arbitrary VNC parameters are refused; no host/port/password fields accepted. Require consent to control and enforce one controller per device atomically. Optional `backend` (`vnc` default, `agent` only when the server enables the host agent, otherwise 503 `AGENT_DISABLED`); an `agent` intent is valid only on `/ws/agent/{intentId}` (subprotocol `rdg-agent.v1`, [docs/19](19_HOST_AGENT_PROTOCOL.md)) and a `vnc` intent only on `/ws/sessions/{intentId}`, so a wrong-route upgrade is refused with 400 before the intent is consumed. The agent backend is exclusive: it needs no other desktop on the node.
3. Response contains intent ID, expiry and approved display quality. Intent/Desktop retain an immutable server-owned quality preset. Browser upgrades `/ws/sessions/{intentId}` with app cookie; edge adds assertion. The ID alone is insufficient authority. Redact it from access logs anyway. The owning app's `/api/session` status includes its active display quality; other apps cannot inspect that profile or intent ID.
4. Validate Origin/Host/JWT/app session/target/mode/expiry and consume once; reserve the controller lease; create fresh guacd transport. Race two upgrades in tests.
5. On `/ws/sessions/{intentId}` return the official Guacamole protocol over WebSocket. Do not invent JSON key events or prepend control messages to that protocol. (`/ws/agent/{intentId}` carries the separate `rdg-agent.v1` protocol of [docs/19](19_HOST_AGENT_PROTOCOL.md) and never mixes with it.) Keep application heartbeat/status on a distinct authenticated `/api` channel as necessary.
6. Server releases lease and resources on termination, even if the browser vanishes. A failed upstream connection consumes the intent; reconnect requires a new one.

## Multi-device registry (optional, `RDG_DEVICE_REGISTRY_ENABLED=true`)
Details and evidence: [docs/20](20_MULTI_DEVICE_ROADMAP.md). The browser never supplies a host, port, protocol or password; a registered device is addressed only by its server-issued ID (`dev_` plus 24 hex characters).

Browser side (behind the normal filter: verified Access identity, app session, CSRF, Origin):
- `GET /api/registry/devices` lists the signed-in owner's non-revoked devices: `id`, `label`, `targetOs`, `status`, `createdAt`, `metrics`. `metrics` is `null` unless the device is `ONLINE` and its last sample is at most 30 s old; otherwise `{ageSeconds, cpu, gpu, memory:{used,total}, disk:{used,total}}` with percentages 0–100 and bytes. Any single value is `null` when the agent could not read it; it is never reported as 0. The gateway keeps only the latest sample, in memory, and neither stores nor logs it. `status` is `ONLINE` only with a live verified connection and a heartbeat newer than 30 s, `OFFLINE` when the heartbeat is stale, otherwise `UNKNOWN`.
- `POST /api/registry/pairing-codes` with `{label, targetOs}` returns `{code, expiresAt}`: 10 characters from `[A-Z2-9]`, single use, valid 10 minutes, at most 5 active per owner. Only a digest is stored.
- `DELETE /api/registry/devices/{id}` revokes (`{"revoked":true}`). A foreign or missing ID returns the same `DEVICE_NOT_FOUND`. A live session ends with the fixed code `DEVICE_REVOKED`.
- `POST /api/connect-intents` with a `dev_` ID requires `backend: "agent"`; ownership is checked again at the WebSocket upgrade. One controller per device (`CONTROL_BUSY`), at most 8 concurrent device sessions.

Agent side (no Access identity; the filter allows exactly two routes, both without Origin, cookie or query):
- `POST /agent/pair` with `{code, publicKey}` (Ed25519, Base64 X.509) returns `{deviceId}`. Every refusal is one fixed `PAIRING_INVALID`; attempts are limited to 5 per source and 30 globally per 10 minutes (`PAIRING_RATE_LIMITED`).
- `GET /agent/connect`, WebSocket subprotocol `rdg-device.v1`: `hello` → `challenge` (nonce) → `proof` (signature) → `ready`, then a heartbeat every 10 s. `ready` carries `"metrics":1`; only then may the agent also send `{"t":"metrics","cpu","gpu","memUsed","memTotal","diskUsed","diskTotal"}` (whole numbers or `null`, all fields required, at most 512 characters) every 10 s, in or out of a session. It never reaches the browser session and does not count as a heartbeat; an invalid sample clears the last one without closing the link. An unfinished handshake is closed after 5 s; at most 16 unverified connections exist at once. The same docs/19 messages then flow for one session at a time.

## Audit records
Each record holds an audit ID, time, opaque user reference (or `anonymous`), node, event, coarse reason code and build. A device ID, where one applies, is kept in a side table and returned as `deviceId` by `GET /api/history`.

| Event | Reason | Device ID |
| --- | --- | --- |
| `BOOTSTRAP` | `AUTHORIZED` | none |
| `OPEN` (desktop admitted) | `ADMITTED` | controlled desktop |
| `CONNECT` | `AUTHORIZED` | none; see the `OPEN` and `END` records |
| `END` | close reason | controlled desktop |
| `UPDATE` | `BOUNDARY_RESERVED` | none |
| `PAIR_CODE` | `ISSUED` | none |
| `PAIR` (anonymous) | `PAIRED` | new device |
| `REVOKE` | `DEVICE_REVOKED`, `BROWSER_REVOKED`, `LOGOUT` | revoked device or trusted browser |
| `ENROLL` | `BROWSER_TRUSTED` | trusted browser |
| `DENY` | failure code | none |

- `DENY` covers HTTP refusals with status 401, 403 or 429, plus `DEVICE_UNKNOWN`, `DEVICE_NOT_FOUND`, `DEVICE_LIMIT`, `INTENT_USED` and `INTENT_EXPIRED`. At most 10 per user reference and code are written in 10 minutes (all unverified callers share one reference); the rest are dropped and not counted.
- Retention is 30 days, at most 1000 `DENY` records and 10000 others. History returns the newest 50 records of the caller and of `anonymous`, with at most the 10 newest anonymous refusals.
- If a record cannot be written, no desktop is opened, no pairing code is disclosed and no browser is trusted. Revocation, pairing with an already spent code, session end and refusals proceed.
- Not recorded: secrets, codes, tokens, cookies, keys, client addresses, device labels, input, clipboard or payloads; refusals inside an already upgraded WebSocket, including the device key handshake on `/agent/connect`.

## State transitions
`IDLE → AUTH_CHECK → INTENT_READY → CONNECTING → ACTIVE_CONTROL | ACTIVE_VIEW → CLOSING → ENDED`.
Failure transitions go to `ENDED` with a reason. A reconnect never reuses a transport handle. Input is enabled only in ACTIVE_CONTROL with a live capture grant. `ACTIVE_VIEW` uses the upstream read-only configuration, not a UI promise.

## Deadlines and heartbeat
Set tunnel absolute expiry to the minimum of the verified identity expiration and the app cap (default 60 minutes from app bootstrap). Limit no-input idle to 15 minutes. Heartbeat, video frames and mouse movement outside a controlled viewer must not extend input activity. Rate-limit activity updates and derive them from authorized input, not an unauthenticated client “still active” claim. Timers use a monotonic duration for enforcement where practical; token timestamps are wall-clock verified with bounded skew.

Reference `session-policy.mjs` tests pure deadline predicates only; it is not JWT signature verification, distributed locking, a scheduler, or the gateway implementation.

## Error taxonomy
`AUTH_REQUIRED` (401), `ACCESS_DENIED` (403), `ORIGIN_DENIED` (403), `CSRF_INVALID` (403), `DEVICE_UNKNOWN` (404), `TARGET_UNAVAILABLE` (503), `CONTROL_BUSY` (409), `INTENT_EXPIRED` (410), `INTENT_USED` (409), `SESSION_EXPIRED` (401), `UNSUPPORTED_CAPABILITY` (422), `RATE_LIMITED` (429). After upgrade use a bounded close reason and nonsecret code; do not send credentials in an exception frame.

## Limits — design defaults to tune from evidence
One control session per target, two concurrent sessions per owner maximum, 30s intents, 10s upstream connect deadline, 16KiB UTF-8 clipboard text maximum, metadata retention 30 days. Separate inbound instruction limits from outbound image sizes. Record p50/p95 measurements before making performance claims. All changing limits are server-authoritative; the UI may display them but cannot increase them.
