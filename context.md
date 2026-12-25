# Project context

Read this first. It says what exists now and where it lives. `AGENTS.md` holds the rules; this file holds no rules of its own.

Last updated: 2026-12-25. Deployment facts come from `task.md` and `PROGRESS.md` as of 2026-12-02. Seen from outside on 2026-12-25: `remote.yapweijun1996.com` runs `62ef12a` and lists only the Ubuntu VM, with the registry switched off, and `remote-mini.yapweijun1996.com`, the documented multi-device address, answers Cloudflare error 1033 (no tunnel connected).

## What this is
A browser (PWA) remote desktop for the owner's Macs: vanilla JavaScript client, Java 17 gateway on embedded Tomcat 9, Cloudflare Access and Tunnel in front. It is an implemented application, not only a specification.

## Current state
- Two desktop backends: Apache Guacamole 1.6.0 with `guacd` (VNC), and a macOS host agent that streams H.264 through a validating gateway relay.
- Multi-device mode (pairing code, dial-out agent, device list, revoke) is implemented for macOS and live on one Mac. It is off unless `RDG_DEVICE_REGISTRY_ENABLED=true`.
- Device load (CPU, GPU, RAM, SSD) on the registered-device cards: in source since 2026-12-25, not in use on any site. It needs the registry mode, a new gateway and a rebuilt agent on each Mac.
- Load of the gateway's own Linux host on the local device card (`HostMetrics.java`, `RDG_HOST_METRICS_ENABLED`, default off, set through `compose.linux-host.yaml`): in source and live on the Ubuntu guest since 2026-12-25 (`62ef12a`). For a host that is also the desktop, such as the Ubuntu guest; GPU shows N/A.
- Optional owner setup and remembered browsers: see `docs/18_OWNER_SETUP_AND_TRUSTED_DEVICES.md`.
- **NOT VERIFIED:** keyboard input effect, clipboard over the dial-out link, a real reboot with autostart, Safari and iOS, a second network, Cloudflare Free plan limits.
- **Not started:** Linux agent, Windows agent, signed installer and hardening (M3 to M5).
- CI: `.github/workflows/ci.yml` runs the tests and the build on push and pull request. It does not run artifact, browser or device checks. See the Actions tab for results.

Open work and owner decisions: `task.md`.

## Known limits and open issues
Fixes made on 2026-12-22 are in source only: none is deployed, and none was tried in a real browser, on a real Mac or against a real `guacd`. They cover keyboard input (stuck V, long commits), `BLOCKED` for registered devices, the VNC input lock, the Mac agent liveness deadline, the slow-viewer receipt (2026-12-25), audit events and the trusted-device check. The agent fix needs a rebuilt agent, which needs Screen Recording and Accessibility granted again.

- Soft-keyboard input is limited to 250 characters per second; a longer commit is rejected whole (`SOFT_TEXT_MAX_PER_SECOND` in `web/src/input.mjs`).
- Under `BLOCKED`, only desktop sessions are refused. Pairing, device dial-in and listing still work; whether they should is an owner decision.
- The Mac agent drops a link on which it hears nothing for 15 s after a ping. With a slow viewer the pong is late, so the gateway sends a receipt (`alive`) during a session; an agent with the deadline needs a gateway with the receipt. Reproduced and fixed on loopback only, with 2 to 4 MiB of buffering added to stand in for a tunnel; not measured through Cloudflare.
- A viewer so slow that one browser write takes over 5 s is still disconnected by the gateway (seen on loopback at 500 kbit/s and below with a 4 Mbit/s stream); the Mac stays online.
- Fixed in source on 2026-12-25, not deployed yet, checked on loopback with stand-in devices: two Macs in session could deadlock their gateway when one dialled in again while the other session ended; a gateway clock that was set back paused the receipts; a session cancelled while connecting left the Mac sending video.
- A key repeat of a held Command+V is not intercepted (code reading, not tested).
- Trusted-device store: a denied check rolls back the deletion of expired records, so turning the clock back could make one valid again.
- `contracts/openapi.yaml` and `docs/04` do not describe the anonymous records or `deviceId` in `/api/history`; `docs/08` does.
- `GatewayIntegrationTest.scopedForeignAppIsDeniedBeforeAndAfterConsumedIntentExpiry` failed once on 2026-12-22 and passed on rerun; cause unknown.
- `DeviceSessionGatewayTest` can time out in `Device.connect` on a busy machine. Cause: the test's fake device sends its `proof` while its `hello` send is still pending, the JDK WebSocket refuses it (`Send pending`), and the fixture ignores that error. Reproduced on 2026-12-25 with the code of `main` (5 of 839 handshakes) and of the load-number branch (2 of 1121). The fixture is not fixed yet; the real agent does not use this code.
- Run `RealAgentDialTest` (`RDG_AGENT_BINARY`) on its own: in one JVM with the gateway tests it starts the JDK HTTP client before they allow the `Host` header, and they fail.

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
| same, `Device*` | Pairing, device registry, dial-in connections, load numbers (`DeviceMetrics`) |
| same, `TrustedDevice*`, `DesktopCredentialStore` | Remembered browsers and stored VNC credential |
| `agent/macos/Sources/` | Swift agent. `Metrics` reads the load numbers. `Dialer` is the dial-out mode in use; `Server` and `Token` are the listener mode, which the current deployment no longer uses |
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
npm run build:web       # needed before the Java tests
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
- The lower sections of `PROGRESS.md` and `docs/17` still say real-Mac release is blocked or that the work is on a branch.
- `qa/acceptance-matrix.csv` does not include later observations.
- `AI_AGENT_TASK_PROMPT.md` was written before the app existed.
- `docs/01` to `docs/11` began as that specification. Some have been updated with the code (for example `docs/08`); 01, 02, 04, 05, 10 and 11 have not changed since 2026-10-02.
- `AGENTS.md` requires a signed Access JWT on every protected API and WebSocket upgrade. The trusted-browser mode and the `/agent/*` bypass are owner-approved exceptions recorded in `docs/18` and `docs/20`. They do not permit further exceptions. On `remote.yapweijun1996.com` the bypass was removed on 2026-12-25. Owner rule: a site shows a computer's load only if that site can also open its desktop.
