# Project context

Read this first. It says what exists now and where it lives. `AGENTS.md` holds the rules; this file holds no rules of its own.

Last updated: 2026-12-22. Deployment facts come from `task.md` and `PROGRESS.md` as of 2026-12-02 and were not re-checked against the live host on 2026-12-22.

## What this is
A browser (PWA) remote desktop for the owner's Macs: vanilla JavaScript client, Java 17 gateway on embedded Tomcat 9, Cloudflare Access and Tunnel in front. It is an implemented application, not only a specification.

## Current state
- Two desktop backends: Apache Guacamole 1.6.0 with `guacd` (VNC), and a macOS host agent that streams H.264 through a validating gateway relay.
- Multi-device mode (pairing code, dial-out agent, device list, revoke) is implemented for macOS and live on one Mac. It is off unless `RDG_DEVICE_REGISTRY_ENABLED=true`.
- Optional owner setup and remembered browsers: see `docs/18_OWNER_SETUP_AND_TRUSTED_DEVICES.md`.
- **NOT VERIFIED:** keyboard input effect, clipboard over the dial-out link, a real reboot with autostart, Safari and iOS, a second network, Cloudflare Free plan limits.
- **Not started:** Linux agent, Windows agent, signed installer and hardening (M3 to M5).
- No CI. The Java tests need JDK 17.

Open work and owner decisions: `task.md`.

## Known issues (not fixed)
Found by code review on 2026-12-22.
- After Command+V from a macOS browser, the V key can stay held on the remote Mac (`web/src/input.mjs`; reproduced in Node, not in a real browser).
- A very long soft-keyboard commit can exceed the gateway message rate and end the session (client side reproduced; gateway rejection from code reading).
- The `BLOCKED` desktop policy does not stop registered dial-in devices (`Sessions.java`; code reading).

## Code map
| Path | What is there |
| --- | --- |
| `web/src/app.mjs` | PWA UI and session flow |
| `web/src/input.mjs`, `soft-keyboard.mjs`, `touch-gestures.mjs`, `mobile-controls.mjs` | Keyboard, pointer and touch input |
| `web/src/adapter.mjs` | Guacamole (VNC) backend |
| `web/src/agent-*.mjs` | Host agent backend: protocol, input, video |
| `web/src/clipboard-*.mjs` | Clipboard |
| `web/src/pwa.mjs`, `web/public/sw.template.js` | Service worker and update handling |
| `gateway/src/main/java/com/rdg/` | Gateway. `Main` wires routes; `AccessVerifier` and `GatewayFilter` authenticate; `Sessions` owns intents and session lifetime |
| same, `DesktopEndpoint`, `GuacdConnector`, `InputPolicy` | VNC path |
| same, `Agent*` | Host agent relay and message validation |
| same, `Device*` | Pairing, device registry, dial-in connections |
| same, `TrustedDevice*`, `DesktopCredentialStore` | Remembered browsers and stored VNC credential |
| `agent/macos/Sources/` | Swift agent. `Dialer` is the dial-out mode in use; `Server` and `Token` are the listener mode, which the current deployment no longer uses |
| `deployment/` | Images, compose overlays, package locks |
| `scripts/`, `qa/` | Build, verification and browser checks; `qa/implementation/` holds dated evidence |
| `reference/`, `prototype/`, `spike/` | Design references and experiments, not production code |

## Commands
```sh
npm ci --ignore-scripts
npm test
npm run test:spike
npm run test:backup
npm run verify          # checks the original handoff at a pinned revision, not this code
npm run test:gateway    # Java tests; JDK 17, downloads Maven on first use
npm run build           # web and gateway, with dependency verification
```

## Read when needed
| Task | Read |
| --- | --- |
| Authentication, security | `docs/04`, `docs/18` |
| Keyboard and input | `docs/03` |
| Host agent protocol | `docs/19` |
| Multiple devices | `docs/20`; adding a Mac: `docs/21` |
| API and sessions | `docs/08` |
| Deployment and operations | `deployment/README.md`, `docs/12`, `docs/17` |
| Before touching a host | `docs/15` |

## Out-of-date text to watch for
- `README.md` and `START_HERE_先读这里.md` still describe real-device use as blocked or the app as unbuilt in places.
- `AI_AGENT_TASK_PROMPT.md` was written before the app existed.
- `docs/01` to `docs/11` began as that specification. Some have been updated with the code (for example `docs/08`); 01, 02, 04, 05, 10 and 11 have not changed since 2026-10-02.
- `agent/macos/README.md` opens by calling the agent a prototype that is not wired in; `docs/20` supersedes that.
- `AGENTS.md` requires a signed Access JWT on every protected API and WebSocket upgrade. The trusted-browser mode and the `/agent/*` bypass are owner-approved exceptions recorded in `docs/18` and `docs/20`. They do not permit further exceptions.
