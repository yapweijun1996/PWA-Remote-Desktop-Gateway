# 13 · Architecture decisions and risk register

## ADR-001 · Reuse a protocol engine
Baseline: official Apache Guacamole Java/JavaScript libraries and guacd, with native macOS Screen Sharing. Build our own small PWA and authorization layer. Rationale: separate product UI from established protocol handling. This is a design choice subject to P0 Mac interoperability, not an owner mandate. noVNC remains a possible alternative; neither Cloudflare nor a domain replaces the remote desktop engine. [S01,S10,S25]

## ADR-002 · Thin Java service, not an invented Guacamole REST wrapper
Use documented Guacamole tunnel APIs. The 1.6.0 WebSocket endpoint extends `javax.websocket.Endpoint`; resolve servlet/WebSocket compatibility explicitly. Do not assume a Jakarta-only framework can consume it unchanged. Do not copy a tutorial's unauthenticated open tunnel into production. [S10,S11]

A stock Guacamole UI with trusted-header authentication is another design, not the selected custom UI contract. Its header-auth extension needs a trusted front-end and a connection data provider; an arbitrary browser-supplied email header is not an authenticated identity. [S24]

## ADR-003 · Independent Mac nodes
One node per target, each with local gateway, guacd and Tunnel route. Avoid building a fleet relay/VPN just to support two Macs. Optional launcher uses top-level links and no cross-origin credential sharing. Mac mini being offline should not prevent direct access to an independently running Air node. A centralized launcher may still be unavailable if hosted on mini.

## ADR-004 · Cloudflare email OTP, plus gateway checks
Use owner's selected Access OTP policy; retain target VNC credential server-side. Do not collect target account passwords or implement an app password database. Gateway auth and active-session control remain required. Upgrade to phishing-resistant IdP auth is optional future work, not misrepresented as inherent to email OTP. [S02,S03,S04]

## ADR-005 · Logical keyboard roles
Provide explicit native and optional LeftAlt→Command mappings. Do not silently remap Control or infer foreground application. Keep browser/OS reserved-key fallbacks visible. Layer profile/state logic above one normalized input stream and below the focused viewer. [S12,S18,S20,S27]

## ADR-006 · No WebRTC in V1
The selected remote transport is HTTPS/WebSocket + Guacamole. A custom ScreenCaptureKit/WebRTC engine is a separate future project requiring codec, capture permissions, signaling, NAT/TURN, packaging and security work. A Cloudflare HTTP Tunnel does not by itself solve arbitrary peer-to-peer WebRTC media transport. Do not advertise the V1 as WebRTC or zero-relay/zero-latency.

## Risks
| Risk | Consequence | Mitigation / gate |
|---|---|---|
| Browser/OS intercepts shortcut | Unexpected local action | Visible remote buttons; tested supported matrix |
| Screen Sharing mode differs by macOS | Login/keys fail | P0 actual-Mac calibration before UI polish |
| Legacy VNC auth/data exposure | Unauthorized access | Private path, separate credential, firewall verification; never public VNC |
| Edge login mistaken for lifetime policy | Session survives intended expiry | Server deadlines/revoke closes upstream |
| Multiple tabs or network loss | Stuck keys/stale control | Owned input state, fresh sessions, no replay, controller lease |
| Compromised mailbox/session cookie | Unauthorized owner access | Mailbox MFA, short bounded sessions, revoke; stronger IdP roadmap |
| Cloudflare/host trust compromise | Desktop confidentiality loss | Explicit trust model, minimal logs; no false E2EE claim |
| Sleep/reboot/container startup | Remote path unavailable | Tested recovery path, keep alternate authorized access |
| Incorrect runtime/library versions | Build/runtime failure | API/version/ARM64 gate, locks and digests |
| Worker update while controlling | Interrupted session or key state | Multi-tab/server-aware update boundary |
| Wrong hostname certificate | Browser TLS failure | First-level examples; verify actual cert coverage |
| False Online/acceptance claims | Owner relies on unavailable access | Evidence levels, truthful status and NOT_RUN defaults |

## ADR-015: host agent prototype beside the VNC path (2026-10-05, owner decision)
Context: on the owner's Mac (macOS 26.6.2) the built-in Screen Sharing in classic VNC password mode applied no modifier keys and ignored client-to-Mac clipboard text, and VNC image streaming scrolled poorly ([diagnosis](../qa/implementation/mac-input-diagnosis-20261004/REPORT.md)). The owner chose to build a free host agent from Apple frameworks rather than add a third-party VNC server.
Decision: prototype `agent/macos` (ScreenCaptureKit, hardware H.264, CGEvent input, plain-text clipboard, loopback WebSocket with token and Origin allowlist). The Guacamole/VNC path stays the supported path and fallback until the exit criteria below are met; nothing is integrated or deployed.
Result so far: modifiers, Spotlight, Chinese text and both clipboard directions work on the real Mac, and no key stays down after a disconnect ([report](../qa/implementation/host-agent-20261004/REPORT.md)).
Exit criteria before any integration: authentication through the existing Access/trusted-device boundary, viewer in the PWA, adaptive bitrate over a real network, measured end-to-end latency, no stuck keys on network loss, recovery after sleep or restart, and an owner decision on the monthly Screen Recording prompt and signing. This changes the project's "official maintained components only" stance for the Mac side and is recorded here for that reason.

No risk score or readiness percentage is assigned without test evidence.

## ADR-016: single-domain, multi-device mode (2026-12-02, proposal)
One hostname, one Free-plan Tunnel and one `cloudflared` on the central gateway host; devices identified by a server-owned Device ID and registered by agent pairing (agents dial out). Supersedes ADR-003 for the new mode only; single-node mode is unchanged. Not approved for deployment; details, stages and open decisions D1–D6 are in [20_MULTI_DEVICE_ROADMAP.md](20_MULTI_DEVICE_ROADMAP.md).
