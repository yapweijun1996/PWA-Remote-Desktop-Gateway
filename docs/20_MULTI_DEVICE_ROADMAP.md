# 20 · Single-domain, multi-device roadmap (proposal)

Status (2026-12-02): **M0–M2 are implemented for macOS and live on one device (the Mac mini); M3–M5 are not started.** The document began as a proposal, so its early sections still read as a plan; the dated update sections at the end are the record of what was built and verified. The feature is off unless `RDG_DEVICE_REGISTRY_ENABLED=true`, and the single-device modes are unchanged. Nothing here authorizes more than the owner approved in each update section: the Access bypass for `/agent/*` and the Screen Recording and Accessibility grants were approved explicitly, and any further host, Tunnel or Access change needs fresh approval (see AGENTS.md "Authority").

## Product goal
A browser-based remote desktop alternative:
- **Controller side:** any browser/PWA plus Cloudflare Access Email OTP. Nothing to install.
- **Controlled side:** a small Remote Desktop Agent on macOS, Windows or Linux, started at boot.
- **Infrastructure:** one public hostname (`remote.yapweijun1996.com`), one Cloudflare Tunnel (Free plan) and one `cloudflared` on the central gateway host. Devices are told apart by a server-owned Device ID, never by a new domain.

## Owner-confirmed requirements (multi-device mode)
IDs use the `RDG-MD-` prefix because `RDG-001`…`RDG-016` already exist in `PROGRESS.md` and the test plan with different meanings.

| ID | Requirement | Design consequence / evidence needed |
| --- | --- | --- |
| RDG-MD-001 | One public domain only | Device ID in path/API, no per-device hostname. Test: no second hostname in any config |
| RDG-MD-002 | One Cloudflare Tunnel only | One `cloudflared` on the central gateway host; agents never run the shared Tunnel (D7). Test: config review |
| RDG-MD-003 | Cloudflare Free plan | No paid Cloudflare feature. Free limits are unverified (NOT_RUN) |
| RDG-MD-004 | Controlled computers install RDG Agent | Agent scope above; signed installers are D5 |
| RDG-MD-005 | Controller installs nothing | Browser/PWA only; no VPN, WARP or helper app. Test: fresh-profile browser run |
| RDG-MD-006 | Cloudflare Access Email OTP login | JWT verified on every API and WebSocket upgrade (AGENTS.md) |
| RDG-MD-007 | Cross-network, multi-computer | Agents dial out; works behind NAT. Test: devices on at least two separate networks (BLOCKED until available) |
| RDG-MD-008 | No VPN, Tailscale or paid VPS | The central gateway runs on owner-owned always-on hardware; if it is off, every device is unreachable (single point of failure, accepted for v1) |

## Relationship to existing decisions
- **ADR-003 (independent Mac nodes, one Tunnel route each)** is superseded *for the new multi-device mode only*. The single-node mode stays supported and unchanged.
- **ADR-015 and `docs/19_HOST_AGENT_PROTOCOL.md`** already define a native macOS agent (ScreenCaptureKit, H.264, CGEvent input) and a validating gateway relay. This roadmap reuses that protocol and the relay rules; it changes how the agent is *reached* (agent dials out instead of the gateway dialling the Mac) and adds a device registry.
- All invariants in `AGENTS.md` still apply (JWT on every API and WebSocket upgrade, server-owned device config, no raw arbitrary proxy, no logging of keystrokes/clipboard/screens/secrets, no queued input).

## First-time install flow (controlled computer)
```
Download RDG Agent → Install → Enter Pairing Code → Authorize Remote Access → Device Online
```
| Step | What happens | Rule |
| --- | --- | --- |
| Download | Signed installer from the gateway dashboard (Add Device → choose macOS, Windows or Linux) | Checksum and signature published; never an unsigned download link (D5) |
| Install | Installs RDG Agent and its autostart entry (launchd / Windows service / systemd) | Needs local administrator approval; the Agent never elevates silently |
| Enter Pairing Code | The person at the computer types the one-time code from the dashboard | Code is single use, short lived, bound to the signed-in Access subject; wrong attempts are rate-limited |
| Authorize Remote Access | The local owner approves on that computer: grant OS permissions (macOS Screen Recording and Accessibility, Windows service rights, Linux capture/input access) and choose default mode (view-only or control) and clipboard on/off | This is explicit local consent; the server can narrow but never widen it, and it can be changed or paused later |
| Device Online | Dashboard shows the device after a verified signed heartbeat and a connection self-check | Until then it is `UNKNOWN`; never a fabricated `ONLINE` |

## Daily use flow
```
Open Browser → remote.yapweijun1996.com → Email OTP → Select Device → Connect
```
Details and untrusted-computer rules are in the next section. Connecting to a device whose local owner has paused access, or whose agent is `UNKNOWN`/`OFFLINE`, shows a fixed error and never retries silently.

## Controller flow (office, hotel or a friend's computer)
1. Open Chrome, Edge or Safari and go to `remote.yapweijun1996.com`.
2. Enter the Email and complete Cloudflare Access OTP.
3. The dashboard lists only the devices this user may use.
4. Pick a device and press **Connect**.
Nothing is installed on the controller: no AnyDesk, VPN or `cloudflared`.

Requirements that follow from using an untrusted computer:
- **Do not offer or silently apply "Trust this browser" (doc 18, 365-day cookie) on an unknown computer.** Enrollment must be an explicit choice that defaults to off; without it the session uses short absolute and idle deadlines.
- Provide a clear **Sign out and end session** action that revokes the gateway session and closes the remote connection; closing the tab alone must also end control after a short grace period.
- Do not persist remote content on the controller: no screenshots, clipboard history or recordings; clipboard sync only with per-session consent and cleared on disconnect.
- Release all modifiers and buttons on blur, hide and disconnect (AGENTS.md); no queued input.
- Never show device addresses, ports or agent details in the dashboard or errors.
- Device ID in the URL is a locator, not a secret; authorization is always re-checked server-side.
- Controller hardware (a keylogger on a hotel PC) cannot be defended by the gateway; the UI should say so near Connect on an unenrolled browser.

## Why one `cloudflared` only
A hostname maps to one Tunnel. Several machines running `cloudflared` with the same Tunnel become *replicas*: Cloudflare may send a request to any of them, so "open Mac mini" could land on Windows. One Tunnel per machine would need one hostname per machine. Therefore only the central gateway host runs `cloudflared`; agents connect **outbound** to the gateway through the same hostname.

```
browser ──https/wss──▶ remote.yapweijun1996.com ──Access (OTP)──▶ Tunnel ──▶ Gateway
agent   ──wss /agent/*──▶ same hostname ──(service token or gateway-verified device key)──▶ Gateway
```
- The `/agent/*` path cannot use interactive OTP. Options: an Access Service Token, or a path-level bypass **only if** the gateway itself verifies a per-device signature. Choice is an open decision (D3).
- Free-plan limits (Access seat cap, WebSocket idle timeout, terms for sustained streaming traffic) must be checked against current Cloudflare documentation before any deployment. They are not verified here.

## Key architectural change
Existing system: **One Gateway = One Device** (the gateway dials one fixed local target). New system: **One Gateway = Multiple Devices**. This is not a UI change. It needs a central Relay that holds one authenticated Agent connection per device (`deviceId → connection`), plus an Agent communication mechanism (pairing, device credential, heartbeat, reconnect). Single-device mode stays available and unchanged.

### Open validation V1: can Guacamole be reused over a self-built reverse connection?
Not yet verified; do not assume. `guacd` is a *client* that opens a TCP connection to the target, so an Agent that dials out does not fit it directly. Candidates to test in a throwaway spike (no production host, no Tunnel change):

| Option | Idea | Concern |
| --- | --- | --- |
| V1-a Native agent path | Agent dials in over `wss` and speaks doc 19 (H.264, input) to the validating relay; Guacamole is not used for these devices | Already built for macOS (ADR-015); new capture/input code for Windows and Linux; no RDP/VNC reuse |
| V1-b Reverse bridge into guacd | Gateway turns each Agent `wss` stream into a one-shot loopback TCP endpoint that `guacd` connects to (thin VNC/RDP agent behind it) | A raw TCP bridge must be bound to one device, loopback only, random port, single use, short lifetime, never user-addressable; otherwise it violates the "no raw arbitrary-target proxy" invariant |
| V1-c Guacamole VNC reverse-connect | Guacamole's VNC support has a listen/reverse-connect mode (to be confirmed against the 1.6 documentation) where the target connects to `guacd` | Still raw TCP into `guacd`; needs an Agent-side tunnel and a listener bound per session |

Pass criteria for any option: correct device selection under concurrent sessions, no cross-device leakage, per-session credential, closes on revoke, no new public port, keyboard/clipboard behaviour measured on a real host, and `AGENTS.md` invariants intact. Recommendation until the spike says otherwise: V1-a as the primary path (it matches the existing relay and needs no raw bridge), with V1-b only if RDP/VNC reuse is needed for Windows or Linux.

## Technical modules
Logical modules, not necessarily separate processes. "Starting point" is the expected reuse and must be confirmed by the M0 source read; it is not verified here.

| Module | Responsibility | Starting point |
| --- | --- | --- |
| RDG Portal | Browser UI: dashboard, Add Device, Connect, viewer | Existing PWA |
| RDG Central Server | Management API, sessions, device lifecycle | Existing Java gateway |
| RDG Agent | Controlled-side program (capture, input, heartbeat, autostart, permissions) | `agent/macos`, new Windows and Linux agents |
| RDG Relay | Validating forward of screen and input data between browser and the right Agent | Doc 19 relay, changed to use Agent-initiated connections |
| RDG Protocol | Bidirectional messages, versioning, limits | Doc 19 v1, extended with pairing, heartbeat and device-auth messages |
| RDG Registry | Device records and status | New (database) |
| RDG Pairing | One-time code issue and redemption | New |
| RDG Security | Access JWT verification, per-user authorization, device credentials, revocation, audit | Existing gateway checks, extended |
| RDG Installer | Install, autostart, uninstall per OS; signed packages | New |
| RDG Diagnostics | Network and device fault diagnosis with fixed, non-sensitive codes | Existing `/api/diagnostics`, extended |

Dependency direction: Portal → Central Server → (Security, Registry, Pairing) and Central Server → Relay → Protocol ← Agent. The Agent depends only on Protocol and its own OS APIs; the Portal never talks to an Agent directly.

## Device credential (no OTP on the Agent)
The Agent never asks a person to redo Email OTP at boot. After pairing it holds an independent **device credential**:
- A key pair generated on the device; the private key stays there (OS key store where available, else a 0600 file) and is never sent anywhere.
- Every connection and heartbeat is authenticated by a signature over a server-issued nonce; the registry holds only the public key.
- The credential identifies the **device**, never a person. A user's rights to use that device are still checked from the Access JWT in the browser session.
- Scope is narrow: it can open the Agent channel for its own Device ID and nothing else (no registry reads, no other device).
- Lifecycle: revoke from the dashboard (immediate disconnect and refusal), re-pair after wipe or reinstall, optional rotation with overlap, expiry only if the owner chooses one. A cloned credential is a known risk; mitigations (OS key store binding, concurrent-connection detection) are listed as M5 work.
- Never logged and never placed in URLs.

## RDG Agent (the only software on a controlled computer)
- One lightweight program per OS, named **RDG Agent**: macOS (extends the existing `agent/macos`), Windows and Linux.
- Background responsibilities (owner list, 2026-12-02):

| Responsibility | Design |
| --- | --- |
| Screen Capture | Per-OS capture (macOS ScreenCaptureKit exists; Windows and Linux new), H.264 per doc 19 |
| Remote Input | Mouse, keyboard and consented plain-text clipboard using the doc 19 message set; releases all keys on disconnect |
| Secure tunnel | Outbound `wss` to the central gateway through the single hostname. **Not** a per-machine `cloudflared` on the shared Tunnel (see D7) |
| Device Registration | One-time pairing code, local key pair, public key stored in the registry |
| Heartbeat | Signed periodic report; the server derives status, a missed heartbeat becomes `UNKNOWN`/`OFFLINE`, never a fabricated `ONLINE` |
| Auto Start | launchd (macOS), Windows service, systemd (Linux) |
| Auto Reconnect | Exponential backoff with jitter; no replay of queued input after reconnect |
| Permission Management | Local, agent-side: view-only vs control, clipboard on/off, a pause switch and an indicator while a session is active; OS permissions (Screen Recording, Accessibility) are surfaced, and the server can only narrow, never widen, what the local owner allows |

- It opens **no inbound port**, includes no VPN, and runs no shell or file-transfer feature.
- It starts at boot (launchd / Windows service / systemd) and reconnects with backoff; it holds its device private key in an OS-protected or 0600 file and never logs input, clipboard, screens or tokens.
- Uninstall or **Revoke** in the dashboard removes the device; a revoked agent is refused on next connect and live sessions are closed.
- "Lightweight" is a target, not a claim: CPU, memory and bandwidth budgets are measured in M1/M3/M4 and recorded before any number is advertised.

## Device registry and pairing
- Device records live server-side (database, not browser-controlled): `id`, `label`, `targetOS`, `ownerSubject`, `allowedUsers`, `publicKey`, `status`, `createdAt`, `revokedAt`.
- Browser requests carry a Device ID only. They never carry host, port, protocol, token or password.
- **Add Device** only mints a pairing code. It never accepts an address.
- Pairing code: random, ≥ 8 characters, single use, ~10 minute expiry, bound to the signed-in Access subject, stored hashed, attempt-rate-limited.
- The agent generates a key pair locally, sends the public key with the code, and afterwards authenticates with signatures, not the code.
- Status is `UNKNOWN` until a real connection check passes; production never fabricates `ONLINE`.
- Revoke closes live sessions and refuses reconnects.

## Stages and evidence gates
| Stage | Scope | Evidence required |
| --- | --- | --- |
| M0 | Registry schema, pairing API, agent authentication, per-user authorization | Unit and integration tests plus negative security tests (forged/absent JWT, expired or reused code, cross-user Device ID, enumeration) |
| M1 | One macOS device end to end through reverse connection, reusing `agent/macos` and the doc 19 relay | Real-Mac run: pair, reconnect after reboot, view, control, stuck-key check |
| M2 | Dashboard: Add Device, list, status, revoke, disconnect | Browser E2E in Chromium; Safari/iOS/Windows PWA stay BLOCKED until run on those |
| M3 | Linux agent (capture, input, clipboard, autostart) | Real Linux host; X11 and Wayland behaviour recorded separately |
| M4 | Windows agent (service, capture, input) | Real Windows host; UAC/secure desktop and lock screen limits documented, not hidden |
| M5 | Hardening and distribution: signed installers, update channel, log review, PWA-update-never-interrupts-a-session | Security review, soak test |

Any gate that needs hardware or accounts we do not have is reported as BLOCKED, never as complete.

## Owner decisions recorded 2026-12-02
| Item | Decision | Effect |
| --- | --- | --- |
| Native agent path | Allowed for macOS, Windows and Linux (native-first); Guacamole stays for the existing single-device mode | Answers V1: option V1-a is the primary path; V1-b/V1-c are fallback only. `AGENTS.md` still says "reuse Guacamole"; update it when M0 starts |
| D2 Registry | SQLite database (the gateway already depends on `sqlite-jdbc`) | Pairing and revoke are dynamic; the metadata backup script must cover it |
| Central gateway host | The existing Mac mini | M1 real-device test runs there; the gateway and one controlled Mac share a host, so a second device on another network is still needed for RDG-MD-007 |
| V1 spike environment | Node protocol prototype first (routing, device signature, revoke, concurrency) | It cannot prove the Java relay works; a Java change is a later step |

## Current status (end of 2026-12-02)
| Stage | State | Evidence |
| --- | --- | --- |
| M0 registry, pairing, device authentication | Done, merged (PR #1) | Gateway tests 188 run / 0 failed, negative security tests included |
| M1 one macOS device through a dial-out connection | Done, live | View, pointer input, busy lock (`CONTROL_BUSY`) and revoke verified through the public origin |
| M2 device list, Add device, revoke in the PWA | Done, live | Browser suites 26 + 13 + 8; live click-through of the Add device and Revoke buttons NOT VERIFIED |
| M3 Linux agent, M4 Windows agent, M5 hardening and distribution | Not started | none |

Decisions D2 (SQLite), D3 (path bypass plus pairing code and device key), D4 (one controller per device) and D7 (outbound `wss`, no per-device `cloudflared`) are decided and implemented. D5 (installer signing) and D6 (company devices) stay open. Cloudflare Free plan limits and terms: NOT RUN.

Not verified: keyboard input effect and clipboard over the dial-out link, a real reboot with the autostart agent, Safari and iOS rendering, a second device on another network (RDG-MD-007), Windows and Linux.

## Open decisions for the owner
- **D1** Agent shape: thin (reverse an existing VNC/RDP service into Guacamole) or native capture agent (extends `agent/macos`). Recommendation: native for macOS (exists), decide per OS afterwards.
- **D2** Registry storage: config file (simple, restart to change) or encrypted database (needed for self-service pairing). Pairing implies a database.
- **D3** Agent authentication on `/agent/*`: Access Service Token vs. gateway-verified device key behind a path bypass.
- **D4** Concurrent controllers per device and per user.
- **D5** Installer signing: Apple Developer ID and Windows code-signing certificate (cost and account ownership).
- **D7** "Cloudflared in the Agent": if each computer ran its own `cloudflared` with the shared Tunnel, Cloudflare would treat them as replicas and could route "open Mac mini" to another machine. Allowed shapes: (a) Agent embeds an outbound `wss` client to the gateway (recommended, matches this document); (b) one Tunnel and one hostname per device, which breaks the single-domain goal; (c) Cloudflare private-network routing with WARP on the controller, which breaks "nothing to install on the controller". Choose before M1.
- **D6** Enrollment scope: personal devices only, or any company device (AGENTS.md currently does not authorize company-device enrollment).

## Known risks
- macOS needs Screen Recording and Accessibility permission granted by a person on the target.
- Windows secure desktop (UAC, lock screen) needs a service-level design; a user-session agent cannot capture it.
- Linux Wayland restricts capture and input injection; X11 is easier.
- A pairing code or agent key is a credential that controls a computer: store hashed or in a 0600 file, never log, never send to the browser.
- Sustained video through a Cloudflare Free plan Tunnel may meet terms or performance limits; verify first.
- No risk score or readiness percentage is assigned without test evidence.

## Update 2026-12-02 (M0 started): V1 Node spike
- Added `spike/v1-relay/` (PROTOTYPE, run with `npm run test:spike`): pairing codes, ed25519 device authentication, Device ID routing, per-user authorization, revoke, heartbeat-derived status. 10 tests pass.
- Proven in the prototype only: single-use hashed expiring rate-limited pairing; wrong key or unknown device refused and never `ONLINE`; foreign and missing Device IDs return the same code; two devices stay isolated under concurrency; second controller refused (D4 default of one, still an owner decision); revoke closes agent and sessions and refuses reconnect; no replay after reconnect; oversized frames close the session.
- NOT proven: the Java `AgentRelay`, a real `wss` transport behind Cloudflare, persistence in SQLite, real agent capture/input, Free-plan limits. The Java relay change and SQLite registry are the next M0 steps.

## Update 2026-12-02 (M0, Java): registry, pairing and device hub
- `DeviceRegistry` (SQLite `device-registry/device-registry.sqlite`, 0600): hashed single-use pairing codes (10 min, 5 active per owner, 5 redeem attempts per source per 10 min), Ed25519 device public keys, owner stored only as a SHA-256 digest, revoke owner-only with one fixed `DEVICE_NOT_FOUND`.
- `DeviceHub`: device-initiated handshake `hello → challenge(nonce) → proof(signature)`; status derived server-side (`UNKNOWN`/`ONLINE`/`OFFLINE`); newest verified connection wins; no queueing to an offline device; revoke drops the live connection; handshake timeout via `sweep()`. Transport-neutral (`Channel`).
- Browser API behind the existing filter (identity, session, CSRF, origin), mounted only when `RDG_DEVICE_REGISTRY_ENABLED=true` (default off): `GET /api/registry/devices`, `POST /api/registry/pairing-codes`, `DELETE /api/registry/devices/{id}`.
- Deliberately NOT mounted: the agent-side redeem endpoint and the agent WebSocket (`/agent/*`). Their authentication is owner decision **D3**; the filter requires a verified identity for every `/api/` path today.
- Tests: 21 new Java tests (registry 8, hub 8, HTTP boundary 5); full Java suite 170 pass. Still NOT done: WebSocket transport for the hub, routing a browser session to a hub device (`AgentRelay` still dials one fixed agent), UI, real agent changes, Cloudflare checks.

## Update 2026-12-02 (M0, Java): D3/D4 decided, dial-in transport and session routing
Owner decisions: **D3 = option 1** (path bypass for `/agent/*`, gateway verifies the device itself), **D4 = one controller per device**, pairing rate limit = per edge address plus a global cap.
- Identity-free routes, only when `RDG_DEVICE_REGISTRY_ENABLED=true`: `POST /agent/pair` (closed body `code`,`publicKey`; 5 attempts per source and 30 in total per 10 minutes) and WebSocket `/agent/connect` (subprotocol `rdg-device.v1`). The filter refuses anything browser-like there (Origin, Cookie, query string) and every other `/agent/*` path is 404.
- `DeviceHub` sessions: one exclusive link per device; states `READY ⇄ SESSION → ENDING → READY`. On session end the gateway sends `{"t":"end"}` and discards late traffic until the agent answers `{"t":"ended"}` (5 s, else the connection is dropped), so frames never leak into the next session. While a session is live and its messages reach the browser, the gateway sends `{"t":"alive"}` to the device at most every 5 s: a slow browser delays the answer to the agent's ping, not this. It is sent only for traffic just read from the device, never by a timer, so a dead link still goes silent; an agent that does not know the message ignores it.
- Browser sessions: `POST /api/connect-intents` accepts a registered Device ID (`dev_…`, backend `agent`) only if the signed-in subject owns it; ownership is re-checked at upgrade. `AgentRelay` then uses the hub link instead of dialling; the docs/19 messages and `AgentPolicy` validation are unchanged, `hello` carries an empty token.
- Tests: 180 Java tests pass (31 for multi-device), including a loopback end-to-end with a disposable dial-in device.
- NOT done / NOT VERIFIED: the Cloudflare Access bypass rule itself (no policy changed yet), the real macOS agent dialling out, UI (Add Device, device list), `/api/devices` listing registered devices, Cloudflare Free limits, any real-device run. Deployment still has the flag off.

## Update 2026-12-02 (M1 started): macOS agent dial-out
- `agent/macos`: `Session` no longer owns a socket (new `SessionLink`); listener mode is unchanged in behaviour; new `Dialer` and `DeviceIdentity` add `--pair` and `--dial` (see `agent/macos/README.md`).
- Evidence: `RealAgentDialTest` launches the real binary against a loopback gateway: pairing (code on stdin, 0600 identity, no replace), signed handshake → `ONLINE`, session start answered with a fixed code, session end keeps the device `ONLINE` and free for the next session, killing the agent removes `ONLINE`. 181 Java tests pass. Listener-mode `security-checks.mjs` on the new build: 15 of 16 pass; "listens on 127.0.0.1 only" failed in the script while a manual `netstat` showed the listener on `127.0.0.1` only (script failure not root-caused).
- NOT VERIFIED: capture/input over dial-out (needs the permitted, installed app build), `wss` through Cloudflare, the Access bypass rule, reboot autostart in dial mode. The installed agent on the Mac mini was not rebuilt or restarted.

## Update 2026-12-02 (M1 steps 1–2): registry flag deployed, Access bypass for `/agent/*`
- Gateway on the Mac mini redeployed with `RDG_DEVICE_REGISTRY_ENABLED=true` (overlay `deployment/compose.registry.yaml`, build `8b1a8a4c88008ed1`).
- Owner-approved Cloudflare Access change: new self-hosted application "RDG Mac mini device agent bypass" for `remote-mini.yapweijun1996.com/agent/*` with policy "RDG device agent bypass" (Bypass, Everyone). The existing application "RDG Mac mini remote" and its owner-only policy were not changed. Rollback: delete the new application.
- Public evidence (no Access session): `POST /agent/pair` bad body 400, unknown code 403, with query/Origin/Cookie 403; `GET /agent/pair` and `/agent/other` 404; WebSocket upgrade on `/agent/connect` without the subprotocol 404, with `rdg-device.v1` 101. Still 302 to Access: `/`, `/api/devices`, `/api/registry/devices`, `/agent`, `/agentx`, `/ws/agent/x`, and `remote.yapweijun1996.com/agent/pair`.
- NOT VERIFIED: a full device handshake and session over `wss`, capture/input over dial-out, autostart in dial mode.

## Update 2026-12-02 (M1 step 3): dial-out agent paired and ONLINE through Cloudflare
- `agent/macos/build.sh` accepts `RDG_AGENT_BUNDLE_ID`, `RDG_AGENT_APP_NAME`, `RDG_AGENT_APP_DIR`; a second bundle `com.rdg.local.agent.dial` ("RDG Agent Dial") was built into `.tools/agent-dial/` and launched with `open … --args --dial`. The installed listener agent was not rebuilt or restarted.
- Evidence: pairing code issued by `POST /api/registry/pairing-codes` (201) from an Access-authenticated page; `--pair` against the public hostname stored a 0600 identity; `GET /api/registry/devices` showed the device `UNKNOWN` before the agent ran and `ONLINE` after the signed handshake over `wss` through Cloudflare.
- NOT VERIFIED: Screen Recording and Accessibility for the new bundle (owner grant pending), a browser session with video and input, end, revoke, autostart in dial mode.

## Update 2026-12-02 (M1 step 4, partial): first real session to a registered device
- Screen Recording granted to "RDG Agent Dial" by the owner; agent restarted in `--dial` mode.
- Evidence from an Access-authenticated page (intent `backend: agent`, device `dev_…`, WebSocket `/ws/agent/{intentId}`): view session → `ready`, `config` (1920×1080, `avc1.4D0028`), `status`, 190 binary frames / 439 kB in 7 s, clean close 1000, device back to `ONLINE`. Control session → `ready` with `control:false`, `controlReason: ACCESSIBILITY_NOT_PERMITTED` (fails closed to view only), 200 frames.
- Negative checks on the live gateway: second intent for the same device while one is pending → 409 `CONTROL_BUSY`; unknown `dev_` id → 404 `DEVICE_UNKNOWN`; registered device without `backend: agent` → 400 `INVALID_REQUEST`.
- NOT VERIFIED: input over dial-out (Accessibility grant pending), clipboard, revoke on the live gateway, autostart in dial mode, the PWA UI path (no device list UI yet).

## Update 2026-12-02 (M1 step 4 complete): input and revoke on the live gateway
- Accessibility granted to "RDG Agent Dial" by the owner. Control session → `ready` with `control:true`, `controlReason: GRANTED`. A pointer move sent through the gateway to video point (700, 400) put the host cursor at exactly (700, 400) (read with `CGEventGetLocation`); one Shift press/release was accepted without error (its effect was not observed). Session end: close 1000, device back to `ONLINE`.
- Revoke during a live view session (`DELETE /api/registry/devices/{id}` → 200): browser socket closed, 0 video frames after the revoke (84 before), device list empty, new intent → 404 `DEVICE_UNKNOWN`, second revoke → 404 `DEVICE_NOT_FOUND`. No error message preceded the close on the browser socket (close code 1000).
- Recovery: the revoked identity file was set aside, a new pairing code issued, the agent re-paired and reached `ONLINE` under a new device id.
- NOT VERIFIED: clipboard over dial-out, autostart in dial mode after reboot, long-session stability, Cloudflare Free-plan limits, the PWA UI path (M2), Windows/Linux agents.

## Update 2026-12-02 (M2): device list, Add device and revoke in the PWA
- Gateway: `/api/diagnostics` reports `deviceRegistryEnabled`; a revocation during a live session sends the browser `{"t":"error","code":"DEVICE_REVOKED"}` before the close (new `DeviceHub.Sink.revoked()`), an ordinary device loss does not.
- PWA 1.5.0: `web/src/device-registry.mjs` (pure helpers, 7 tests) and launcher wiring in `app.mjs`: registered device cards with the reported state (Online/Offline/Unknown; a failed listing shows Unknown), selection, connect with `deviceId` + `backend: agent` only, a 10 s status poll while the launcher is visible and idle, Add device dialog (one-time code, countdown, command without the code, code removed on close/expiry/pairing), revoke behind a confirmation that names the device. With the flag off the launcher is unchanged.
- Evidence: 276 unit tests, 181 gateway tests, browser suites 26 + 13 unchanged, new `npm run test:registry-browser` 8 checks (registry API is a labelled test double in that file; it proves page behaviour only).
- NOT VERIFIED here: Safari/iOS rendering of the new dialogs, Windows/Linux agents (only macOS can be paired from the UI).
- Deployed to the Mac mini the same day: image `sha256:1cabe0c5e52d…`, build `1.5.0 (bcf356a223ef8de5)`; rollback is `~/rdg-mac-mini/rdg.env.bak-m2-1796205623` (image `sha256:cd342f0d…`). A first image built from a stale `web/dist` and jar was replaced at once: run `node scripts/build-web.mjs` and `maven package` before `docker-buildx build`.
- Live evidence in the built-in browser: the launcher lists "Mac mini (dial-out)" as Online beside the local device; choosing it and opening a view-only session reached CONNECTED with a 1920×1080 picture; End session returned to READY.
- Open: right after that session ended the card showed Unknown once and returned to Online on the next poll, while the gateway reported ONLINE throughout a repeat of the same sequence through the API (not root-caused; the page-side poll is the suspect).

## Update 2026-12-02: dial-out autostart; listener agent retired on the Mac mini
- `agent/macos/autostart.sh` (install/remove/status) adds the LaunchAgent `com.rdg.agent.dial`. Evidence on the Mac mini: launchd started the agent (`runs = 1`), a killed agent was restarted within the throttle interval (`runs = 2`), and the device returned to `ONLINE`; a control session through the public hostname reported `control:true` / `GRANTED` with video, so the permissions hold for a launchd start.
- Owner decision: one agent only. The listener agent process was stopped and `RDG_AGENT_ENABLED=false` set in the private env file (the overlay, token file and `.tools/agent` bundle are kept). Live evidence: diagnostics `backends: ["vnc"]`, nothing listens on 5960, a local-device `backend: agent` intent → 503 `AGENT_DISABLED`, the registered device still connects. Rollback: restore `~/rdg-mac-mini/rdg.env.bak-retire-1796206056`, recreate the gateway and start `.tools/agent/RDGAgent.app`.
- The one-off "Unknown" card after a session end was not reproduced in an instrumented repeat (every poll returned `ONLINE`); a single failed poll shows Unknown by design. No code change.
- NOT VERIFIED: an actual reboot (autostart after login, external volume mounted in time), behaviour at the login window before the user logs in.

## Update 2026-12-02 — pre-merge code review of M0–M2

Review of the whole branch before merging to `main`. Four findings were fixed; none changes the protocol or the stored data.

- **Overlapping writes to a device.** The WebSocket container refuses a second asynchronous send while one is in flight. A burst (input, then the hub's `end`) could therefore fail and drop a healthy device until it redialled. `SerialSender` now writes one message at a time, in order, with a bounded wait list (32) that is discarded on close and never replayed; a device that cannot keep up is closed. This is the most likely cause of the brief `UNKNOWN` seen once after a session ended, but that link is NOT VERIFIED (the symptom was never reproduced).
- **Pairing limit table.** Refused redeem calls left an entry per source that was only pruned behind the limit check, so the table could grow without bound while the global limit was refusing. It is now bounded before anything is added.
- **Unverified device connections** are capped at 16; over the cap a new one is closed at once, so strangers on the identity-free `/agent/connect` route cannot hold every connection slot.
- **Agent: a session that ends on the device** (capture stopped, a failure, a timeout) left the gateway holding the device as busy with a frozen picture. The dial-out agent now drops its link in that case, as the listening agent always did, and redials.

Evidence: gateway tests 188 run / 0 failed / 1 skipped, web unit tests 276 passed, browser suites 26 + 13 + 8 passed, agent sources compile. NOT VERIFIED live: the running gateway image and the installed agent on the Mac mini are still the builds from before this review. Rebuilding the agent changes its signature and can make macOS ask for Screen Recording and Accessibility again.

Noted, not changed: an attacker can use up the global pairing limit (30 attempts per 10 minutes) and block pairing for that window. The 10-character code already makes guessing impractical, so the global limit mostly trades availability for little; it stays as the owner approved it.

## Update 2026-12-02 — review fixes live on the Mac mini

Owner-approved deployment of the review commit (056b2fc, merged as ff2de43).

- Gateway image `sha256:193a25623fcdeeb3c0f4296e0883ee8a39a154a80f87df5e1d84c1bcea0fc8d7`; previous image `sha256:1cabe0c5…` is in the env backup `rdg.env.bak-review-1796206972`.
- Agent rebuilt (binary sha256 `25ed87af7a80c323650af4c4180d156b59a277efb1caf4540115d14af2af738e`), copied to the internal disk at `~/Applications/RDG/RDGAgentDial.app`, autostart repointed there. The copy under `.tools/agent-dial/` on the external volume is no longer used.
- The rebuild invalidated both privacy grants while their switches still showed on. Clearing this bundle's entries with `tccutil reset` and granting again (owner, system password) restored them; see the agent README.

Evidence, through the public origin from a signed-in browser:

| Check | Result |
|---|---|
| View of the screen | PASS: 102 video frames in 4 s, 1920x1080 |
| Control granted | PASS: `ready` reports `control:true`, `GRANTED` |
| Pointer input, in order | PASS: 60 moves ending at (990,620); the system cursor read (990,620) |
| 60 moves then an immediate end | PASS: session closed 1000 and the device stayed ONLINE in 6 polls over about 4 s (the overlapping-write case) |
| Session that fails on the agent | PASS: with Screen Recording missing the browser got `SCREEN_RECORDING_NOT_PERMITTED` and the device was ONLINE again, not held busy |

Input still in flight when a session is ended is dropped, not delivered late: in the immediate-end run the cursor stopped at the 7th of 60 moves. That is the intended rule (no queued or replayed input).

NOT VERIFIED: keyboard input effect, clipboard over dial-out, a real reboot, Safari and iOS, the pending-connection cap and the attempt-table bound against the live gateway (unit tests only).

## Update 2026-12-02: legacy credential files removed

Owner-approved cleanup after the listener agent was retired. The deployment no longer mounts the listener agent token (`compose.agent.yaml` and `RDG_AGENT_*` removed from the Mac mini's deploy command and env; env backup `rdg.env.bak-notoken-1796207694`), the gateway was recreated once (healthy, device ONLINE again), and then `agent.token` and the revoked identity file `device.revoked-*.json` were deleted. Only the live `device.json` remains. Rollback of the deployment change is the env backup plus the previous compose command; the deleted token cannot be restored, and re-enabling the listener mode would need a new token (`--init-token`).

## Update 2026-12-02 — end of day: installer plan and open work

Question raised: can the agent ship as a `.dmg` or `.exe` with an easy setup? Answer recorded here so it is not rediscovered.
- **macOS `.dmg`: feasible, medium effort.** A small first-run window can take the gateway address and pairing code (no terminal), register the login autostart and guide the permissions. Screen Recording and Accessibility cannot be granted by an installer: the person at the Mac must switch them on and enter their password. An unsigned app is blocked by Gatekeeper on first open (right-click, Open); signing and notarization need an Apple Developer account (D5). A stable signature would also stop every update from invalidating the grants.
- **Windows `.exe`/`.msi`: not possible yet.** There is no Windows agent (M4); lock screen and UAC need a service-level design, and a code-signing certificate is a separate cost.
- Owner decision: do this later. The work list and the decisions needed are in [task.md](../task.md).

## Update 2026-12-25: launcher redesign (PWA 1.6.0)
- The device list and the connection panel are separate columns (stacked on phones). A row is chosen with one click or key press; "Prepare connection" is gone. The rules are in [docs/07](07_UI_UX.md), "Launcher and preferences".
- Changed default: a registered device that is Online is now offered before the gateway's own Mac, whose desktop is untested. The page never switches away from a listed choice, and the agreement is asked again for another device. The connect request is unchanged (`deviceId` + `backend: agent` for a registered device).
- A device that cannot be opened keeps its reason in the list and cannot be chosen, also not by a forced DOM event; the gateway still decides.
- The form for the Screen Sharing password names the Mac it belongs to, because that Mac need not be the chosen device.
- Deployed to the second Mac the same day: image `sha256:f0aa72d34b3d…`, build `1.6.0 (075f18e46c7c46c7)`, only the gateway container replaced, about 1 s without an answer. Its labels name the source tree it was built from. Rollback is the previous image `sha256:87f54ccc764f…` (1.5.0) with the saved environment file; the database format is unchanged. Checked afterwards: every served file equals the reviewed build, protected routes refuse missing, forged and header-only identities, the public address still leads to Access, and the paired agent came back Online. A real desktop session from the new page was not opened.
- Replaced later that day by image `sha256:6072de431909…`, built from commit `6a4f07f`: the same web build, and a gateway that sends the slow-viewer receipt. Only the gateway container was replaced, 0.7 s without an answer; the same checks passed, and the agent reconnected without being restarted or reinstalled. Rollback is `sha256:f0aa72d34b3d…` with its saved environment file. Not tried with a really slow viewer.
- Update path, rehearsed in Chromium against a local server: a browser that has 1.5.0 installed shows 1.6.0 after one reload, because pages come from the network first. "Update to 1.6.0" then appears once, to replace the offline worker.

## Update 2026-12-25: launcher says why no desktop can be opened (PWA 1.6.1)
- The launcher blamed the agent when only the page's own access had ended. It now tells an ended access, an expired Cloudflare Access sign-in, a silent gateway and too many verifications apart. The rules are in [docs/07](07_UI_UX.md), "When access or the gateway is the problem".
- Deployed to the second Mac the same day: image `sha256:e91045d67562…`, built from commit `48cd1c9`, web build `1.6.1 (a54be621bd0bc2da)`. Only the gateway container was replaced, 1.3 s without an answer. The device file, all other settings and the database format are unchanged. Rollback is `sha256:6072de431909…` with its saved environment file.
- Seen on the live page before the switch: 1.6.0, loaded 72 minutes earlier and with no gateway restart since, showed the paired Mac as Unknown with "The agent is not connected".
- Confirmed on the live page after the switch, with a second restart (1.0 s) while 1.6.1 was open: 2.5 s after the restart began the page said that the access had ended and offered one button, one click brought the devices back, and the agent was never blamed. The agent process kept running and reconnected by itself.
- Checked afterwards: every served file equals the reviewed build, protected routes refuse missing, forged and header-only identities, and the public address still leads to Access.
- NOT VERIFIED: a real expired Access sign-in (only simulated), a gateway that stays silent for longer on the live site, Safari and iOS, a desktop session opened from the new page.

## Update 2026-12-25: load numbers on the device cards (gateway and page live on the second Mac, no agent rebuilt)
- The dial-out agent reports CPU, GPU, memory and storage every 10 s over its existing verified connection; the launcher shows them on each registered device. No new route, port, hostname or Access rule. Contract: `docs/08`; definitions: `agent/macos/README.md`.
- Mixed versions keep working: an old agent sends nothing (shown as Unknown), and a new agent sends nothing to a gateway that does not announce `metrics`.
- Verified locally: gateway tests; the real agent on a MacBook Air against a loopback gateway; the launcher in Chromium with a labelled registry test double.
- On the second Mac the gateway and the page have it since release 1.6.1 went live there. Its agent is still the old one, so the card says "No current load data"; numbers need a rebuilt agent, which needs its two macOS permissions again.
- NOT VERIFIED: load numbers from a Mac mini, Safari and a real iPhone.
