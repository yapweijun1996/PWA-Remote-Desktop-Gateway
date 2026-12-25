# Project context

Read this first. It says what exists now and where it lives. `AGENTS.md` holds the rules; this file holds no rules of its own.

Last updated: 2026-12-25. The first Mac's gateway cannot be reached: by the owner's note of 2026-12-18 its address is retired, and on 2026-12-25 no tunnel ran behind it (Cloudflare error 1033). What `task.md` and `PROGRESS.md` say about that Mac is from 2026-12-02. On `remote.yapweijun1996.com` the Ubuntu guest runs `e2aa0db` (PWA 1.6.0) since 2026-12-25, with the registry switched off.

## What this is
A browser (PWA) remote desktop for the owner's Macs: vanilla JavaScript client, Java 17 gateway on embedded Tomcat 9, Cloudflare Access and Tunnel in front. It is an implemented application, not only a specification.

## Current state
- Two desktop backends: Apache Guacamole 1.6.0 with `guacd` (VNC), and a macOS host agent that streams H.264 through a validating gateway relay.
- Multi-device mode (pairing code, dial-out agent, device list, revoke) is implemented for macOS. It is off unless `RDG_DEVICE_REGISTRY_ENABLED=true`.
- Live on one Mac of the owner, called the second Mac in these documents: its own gateway since 2026-12-25 (PWA 1.6.1, gateway from `48cd1c9`, agent from `35be575`). The first Mac went live on 2026-12-02 (PWA 1.5.0); its address is retired, and what still runs on it was not checked.
- The launcher page is redesigned in release 1.6.0 (`docs/07_UI_UX.md`, "Launcher and preferences").
- Release 1.6.1 makes the launcher tell an ended access, an expired Cloudflare sign-in and a silent gateway apart (`docs/07_UI_UX.md`, same section). It runs on the second Mac since 2026-12-25 (web build `a54be621bd0bc2da`). `/build.json` of a site names the release it runs.
- Device load (CPU, GPU, RAM, SSD) on the registered-device cards: in source since 2026-12-25. It needs the registry mode, a new gateway and a rebuilt agent on each Mac. The second Mac has the gateway and the page but still the old agent, so its card says "No current load data".
- Load of the gateway's own Linux host on the local device card (`HostMetrics.java`, `RDG_HOST_METRICS_ENABLED`, default off, set through `compose.linux-host.yaml`): in source and live on the Ubuntu guest since 2026-12-25 (`62ef12a`). For a host that is also the desktop, such as the Ubuntu guest; GPU shows N/A.
- `localDevice.targetOS` in the device file may be `macOS` or `Linux`, and the page names the gateway's computer by it. The Ubuntu guest's file says `Linux`; gateways up to `62ef12a` refuse that, so a rollback restores the file together with the image.
- Optional owner setup and remembered browsers: see `docs/18_OWNER_SETUP_AND_TRUSTED_DEVICES.md`.
- The owner confirmed a normal desktop session on the Ubuntu guest with 1.6.0 on 2026-12-25 (no detailed checks recorded).
- **NOT VERIFIED:** keyboard input effect, clipboard over the dial-out link, a real reboot with autostart, Safari and iOS, a second network, Cloudflare Free plan limits.
- **Not started:** Linux agent, Windows agent, signed installer and hardening (M3 to M5).
- CI: `.github/workflows/ci.yml` runs the tests and the build on push and pull request. It does not run artifact, browser or device checks. `scripts/maven.sh` retries the Maven download on 429, 5xx and timeouts for up to two minutes; a longer rate limit still fails the run, so rerun it. See the Actions tab for results.

Open work, open review findings and owner decisions: `task.md`.

## Known limits and open issues
Fixes made on 2026-12-22 run only on the second Mac. There the owner opened its desktop from a browser through the agent; the fixes themselves were not tried one by one, and nothing was tried against a real `guacd`. They cover keyboard input (stuck V, long commits), `BLOCKED` for registered devices, the VNC input lock, the Mac agent liveness deadline, audit events and the trusted-device check. If the first Mac is used again, its agent must be rebuilt for the agent fix, and then needs Screen Recording and Accessibility granted again.

The slow-viewer receipt (2026-12-25) runs on the second Mac's gateway since the same day. Its agent needed no update: it counts any message as an answer. Not tried with a really slow viewer.

- Pages up to release 1.6.0 blame the agent when only the page's access has ended: after a gateway restart, and after one hour with an open launcher, registered devices show Unknown with "The agent is not connected" until the page is reloaded. Release 1.6.1 fixes this.
- Soft-keyboard input is limited to 250 characters per second; a longer commit is rejected whole (`SOFT_TEXT_MAX_PER_SECOND` in `web/src/input.mjs`).
- Under `BLOCKED`, only desktop sessions are refused. Pairing, device dial-in and listing still work; whether they should is an owner decision.
- The Mac agent drops a link on which it hears nothing for 15 s after a ping. With a slow viewer the pong is late, so the gateway sends a receipt (`alive`) during a session; an agent with the deadline needs a gateway with the receipt. Reproduced and fixed on loopback only, with 2 to 4 MiB of buffering added to stand in for a tunnel; not measured through Cloudflare.
- A viewer so slow that one browser write takes over 5 s is still disconnected by the gateway (seen on loopback at 500 kbit/s and below with a 4 Mbit/s stream); the Mac stays online if it can confirm the end of the session within 5 s (`DeviceHub.sweep` in `task.md`).
- Fixed on `main` on 2026-12-25 (`2d6f5e6`), but on no live gateway yet, and checked only on loopback with stand-in devices: two Macs in session could deadlock their gateway when one dialled in again while the other session ended (so deploy the fix before one gateway serves two Macs); a gateway clock that was set back paused the receipts; a session cancelled while connecting left the Mac sending video.
- The browser checks have fixed time limits (10 s to start the fixture in `scripts/test-browser.sh`, 8 s for some steps). On a busy machine they end as "Fixture failed to start" or "Timed out". That means not tested: rerun the suite alone.
- A key repeat of a held Command+V is not intercepted (code reading, not tested).
- Trusted-device store: a denied check rolls back the deletion of expired records, so turning the clock back could make one valid again.
- `contracts/openapi.yaml` and `docs/04` do not describe the anonymous records or `deviceId` in `/api/history`; `docs/08` does.
- `test:browser` failed once on 2026-12-25 at "Generic offline page", while six suites ran at the same time. Cause unknown. The check now waits up to 5 s for the page and reports which page was shown; since then it passed in every run, also under that load.
- `DeviceSessionGatewayTest` can time out in `Device.connect` on a busy machine. Cause: the test's fake device sends its `proof` while its `hello` send is still pending, the JDK WebSocket refuses it (`Send pending`), and the fixture ignores that error. Reproduced on 2026-12-25 with the code of `main` (5 of 839 handshakes) and of the load-number branch (2 of 1121). The fixture is not fixed yet; the real agent does not use this code. A fixture that sends `proof` only after `hello` has gone out passed every run in a scratch copy.
- `DeviceSessionGatewayTest.intentsAreRefusedForForeignUnknownOfflineAndWrongBackendDevices` can fail on a busy machine where it expects `activeDesktop: false` right after a session closed (seen once on 2026-12-25). Cause: the gateway closes the browser's socket before it removes the session (`Desktop.end` in `task.md`). That order is older than the fixes of that day.
- Run `RealAgentDialTest` (`RDG_AGENT_BINARY`) on its own: in one JVM with the gateway tests it starts the JDK HTTP client before they allow the `Host` header, and they fail.

## Code map
| Path | What is there |
| --- | --- |
| `web/src/app.mjs` | PWA UI and session flow |
| `web/src/input.mjs`, `soft-keyboard.mjs`, `touch-gestures.mjs`, `mobile-controls.mjs` | Keyboard, pointer and touch input |
| `web/src/device-registry.mjs` | Device list rules: which device is offered, status, pairing helpers |
| `web/src/page-scale.mjs` | Keeps pages at scale 1 on touch devices (owner decision, `docs/07`) |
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

`npm test` and `npm run verify` read an old revision from the Git history. In a shallow clone, or in an export without `.git`, they fail although nothing is wrong (tried on 2026-12-25).

Browser checks are not in CI: `npm run test:browser`, `test:agent-browser`, `test:registry-browser`, `test:connect-browser` and `test:login-browser`. They need `RDG_PLAYWRIGHT_MODULE` (path of a `playwright-core` module) and `RDG_TEST_CHROMIUM` (path of a Chromium binary), and all but `test:connect-browser` need Java 17. Without a local Java, a `java` wrapper first in `PATH` that runs the `maven:3.9-eclipse-temurin-17` image (repository mounted at the same path, host network) is enough for them and for `test:gateway`; tried with Colima. `test:connect-browser` uses the existing `web/dist` (run `npm run build:web` first); the others rebuild it, so run several at once only from separate copies, with a different `RDG_FIXTURE_PORT` for the first three. Run all five after a UI change: `test:connect-browser` failed unnoticed from `c2d48d0` (2026-10-21) to 2026-12-25 because it still expected the old phone layout.

The gateway accepts ten access verifications per person and minute. A check that loads the page more often fails with `RATE_LIMITED` at a later step that has nothing to do with it, so count the page loads when you add steps.

The connect and login checks stop themselves after 120 s and after 45 to 60 s. On a busy machine that ends as `CONNECT_BROWSER_DEADLINE` or exit 124, which means not tested, not a product failure. On 2026-12-25 both passed in a scratch copy with only the total limit raised.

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
- `docs/01` to `docs/11` began as that specification. Some have been updated with the code (for example `docs/08`); 02, 04, 05, 10 and 11 have not changed since 2026-10-02, and 01 only in its page-zoom rule.
- `AGENTS.md` requires a signed Access JWT on every protected API and WebSocket upgrade. The trusted-browser mode and the `/agent/*` bypass are owner-approved exceptions recorded in `docs/18` and `docs/20`. They do not permit further exceptions. On `remote.yapweijun1996.com` the bypass was removed on 2026-12-25. Owner rule: a site shows a computer's load only if that site can also open its desktop.
