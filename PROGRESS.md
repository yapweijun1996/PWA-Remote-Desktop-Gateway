# Implementation progress

## Maintenance — 2026-12-25

On `main`, with the CI run of each push passed (the first run of `9e8e6da` failed on a Maven 429 and passed when rerun):

- `dd770fb`: the gateway tells the Mac agent its link is alive while a viewer is slow. Reproduced and fixed on loopback only.
- `9e8e6da`: `docs/07` and `docs/17` describe the phone bottom sheet.
- `d6be127`: the Maven download retries temporary errors. Tested against a local server that answers 429, 503 and 404, and once against Maven Central.
- `c4f63d3`: two update tests in `web/src/pwa.test.mjs` wait for the worker's version instead of 10 ms. One had failed on a busy machine; the other passed there even with its guard removed.

Later the same day; the CI run of the merge `de3fca8`, which holds all of it, passed:

- `6a4f07f`: PWA 1.6.0, the redesigned launcher.
- `48cd1c9`: PWA 1.6.1. The launcher tells an ended access, an expired sign-in and a silent gateway apart and no longer blames the agent for them. Like 1.6.0 it was pushed with `[skip ci]` after all local checks.
- Both releases went live on the second Mac: three replacements of its gateway container, about 1 s without an answer each. Record: `docs/20`; steps: `docs/12`.
- `65210b4`: gateway fixes for two Macs in session, a clock set back and a session cancelled while connecting (`2d6f5e6`), all found in a code review of `dd770fb`. Their seven tests fail on the old code and pass on the new. With stand-in devices on loopback the deadlock was gone in nine attempts, and the slowest request while a Mac dialled in again took 0.67 s instead of 4.7 s. Not tried with a real Mac, browser or Cloudflare, and on no live gateway yet. The other 12 findings of the review are open (`task.md`).
- Checked for `de3fca8` on the second Mac: web 293 passed; gateway 233 run, 0 failed, 1 skipped; browser suites main 26, agent 13, registry 15, connect and login passed. Run in two groups of three, because the machine was busy.

Load numbers and release `48cd1c9` (1.6.1):

- The Ubuntu guest shows its own load since the same day (`e2aa0db`). The second Mac waits for a new agent (`task.md`).
- Owner rule: a site shows the load only of computers whose desktop it can open. Each gateway keeps to its own computers; nothing is registered elsewhere just to show numbers.
- Checked for `48cd1c9`: web 293 passed; gateway 226 run, 0 failed, 1 skipped; browser suites main 26, agent 13, registry 15, connect and login passed. Registry and connect first timed out on a busy machine and passed when rerun alone. The new Mac agent passed its liveness test; its CPU reading was close to `top`. It was not run against the live gateway.

Lessons:

- Change `targetOS` in the device file together with the image, and roll both back together.
- With Docker on a Mac, the gateway sees the hidden Linux guest, not the Mac. Only the agent can report the Mac's load.
- Before building on a shared host, look again at the running containers and image tags: two sessions prepared the same release under the same tag.
- A fixed short wait in a test can fail for no reason or check nothing. Wait for the event. To prove the fix, delay the message on purpose, then break the product code and see the test fail.
- When a browser check fails, first look for the commit where it began to fail; an expectation can be older than the design.
- Several sessions work on this repository at the same time. The launcher release and the wait in `pwa.test.mjs` were each fixed twice on this day. Fetch and compare `origin/main` and the open branches before starting, and again before pushing.
- A page must not name a cause it cannot know. Every failed status request showed "The agent is not connected", also when only the page's own access had ended, so the search started at the wrong computer. Tell the failures apart first, then offer the step that helps. To check it, restart the gateway while a page is open, and leave one open for more than an hour.
- Prove a UI fix on the old page as well: the new check has to fail there, at the reported defect. Take the before and after pictures from the same made-up data and look at each one. Here a "normal" picture showed Unknown, because the state the script waited for was already true on the old page.
- A merge without conflict marks can still be wrong. Two branches had both added the helper `unknownDevices`, and the merged file exported it twice. Read the merged files and run all checks again, not only those of the own change.
- A check that grows can hit the product's own limits, and then fails at a later step with a misleading message (ten access verifications a minute, `context.md`). Test such a limit on purpose, as the last step.
- A sign-in page is no proof that a gateway runs behind it. `docs/21` still sent people to an address without a tunnel; `docs/12` now has a check that tells the two apart.
- In Tomcat, closing a WebSocket runs its close handler on the same thread, before `close()` returns. While a shared lock is held, only note that a session ended, and tell the others after the lock is released (`DeviceHub.flush`). A fake socket in a test must call the handler from `close()` too, or it hides the fault.
- When a test fails after a merge, run the old and the new code at the same time under the same load, and let the test print the errors it swallows. Two Java tests failed that way on this day, and both causes were older than the merge. Reruns that pass prove nothing about a rare failure.
- `git merge-tree --write-tree main BRANCH` prints the tree that a merge will give, so that exact result can be tested before `main` changes. A folder with the same hash in two commits (`git rev-parse COMMIT:gateway`) holds the same code; its earlier test results still count if the other folders those tests use are the same as well.

## Multi-device mode — 2026-12-02

M0 (registry, pairing, device authentication), M1 (one macOS device over a dial-out connection) and M2 (device list, Add device, revoke in the PWA) are implemented, reviewed and merged to `main` (PR #1, PR #2). They are live on the Mac mini behind the existing hostname; the only access-policy change is the owner-approved Bypass application for `/agent/*`. A pre-merge code review fixed four defects (serialized device writes, bounded pairing-attempt table, capped unverified connections, device released when a session ends on the agent).

Verification: gateway 188 tests (0 failed, 1 skipped), web 276, browser suites 26 + 13 + 8; live session through the public origin showed 102 frames in 4 s, `control:true`, ordered pointer input and the device staying ONLINE after a burst of input followed by an immediate end. NOT VERIFIED: keyboard effect, clipboard over dial-out, real reboot with autostart, Safari/iOS, a second network, Cloudflare Free limits. M3–M5 (Linux, Windows, distribution) are not started. Details and dated evidence: `docs/20_MULTI_DEVICE_ROADMAP.md`.

Open work and owner decisions (installer, second Mac, remaining verification) are listed in `task.md`; adding another Mac today is described in `docs/21_ADD_A_MAC.md`.

## Workspace layout refinement — 2026-10-04

The owner requested implementation of the approved compact workspace image, followed by a commit and merge into local `main`. Work is prepared on `codex/compact-workspace-ui` from `f9a069b`. One shared header replaces the connected brand/toolbars; secondary controls move into an accessible disclosure. Release all and End session remain visible, and fullscreen includes the header. Windows keyboard profiles, optional clipboard consent, server session cleanup and authentication contracts are preserved. View-only status now survives resize/focus pause.

109 Node tests, the web build and 19 local Chromium browser scenarios PASS. The requested 862×844 header measures 65px; 320–1440px, the 840/841px breakpoint, long labels, landscape, menu focus, native Chromium fullscreen, view-only and sign-out were checked. Browser APIs/Guacamole are simulated and explicitly labelled; they do not prove real Mac input, scaling or revocation. Full Java/official-protocol fixtures were not rerun because this host has no Java runtime. Independent source review found no P0/P1; its narrow-window concern was reproduced at 761px and fixed. No deployment, push, host or Access/Tunnel change is included. See `qa/implementation/WORKSPACE_LAYOUT.md` and its scoped artifact ledger for current UI evidence; prior implementation receipts remain historical for their recorded builds.

## Previous local implementation restoration

Current branch: `codex/real-local-gateway`. Original `main` is preserved at `96bc1331015ff5c8e3aae6049e35f10ee3c812d1`.

The owner's selected option A authorizes local implementation and verification. This checkout restores the already implemented `codex/production-gateway` at `f815571b2427551d34fbf7e85abb639bcef19069`; it does not replace or restart the existing local pilot. The prior managed checkout is absent, but its branch and running containers remain.

Current local preparation, official-protocol integration and Chromium fixture checks pass. Real Mac authentication/display/input remains **BLOCKED** pending the exact approved target and owner-provisioned credential prerequisite. No new real authentication attempt has been made. Loopback and container-to-host RFB greetings were observed; classic VNC and ARD are offered, and the existing encrypted credential file exists. These observations do not prove that credential works.

The current report and artifact ledger are `qa/implementation/RESTORED_IMPLEMENTATION.md` and `qa/implementation/restored-artifacts.json`. They supersede historical counts and current-state claims below. The unchanged real-system acceptance rows remain BLOCKED. Current strict signed-JWT rules remain in AGENTS.md; optional trust enrollment is inherited code, disabled by default, and is not activated or migrated by this work.

RDG-001/002/005–012: existing code restored, reviewed at relevant boundaries and revalidated locally. RDG-003/004: handshake-only preflight observed; real display, input and modifier calibration unresolved. RDG-013–015: no new deployment or fleet/controller/recovery acceptance performed.

## Historical record retained for provenance

# Historical production-gateway progress

Branch: `codex/production-gateway`, isolated managed worktree. Original `main` remains at `d0ce352` with no changes. The current local implementation is complete for review; real-device/public acceptance is BLOCKED. Source revision and exact output identities are in `qa/implementation/artifacts.json`.

## Authority and environment

Local software preparation and disposable fixtures are authorized. No personal target, Cloudflare account/policy, Tunnel, host permission, Screen Sharing, firewall, company device or existing MCP service was changed. On 2026-10-03 the owner approved bounded localhost testing on this development Mac. Read-only preflight confirmed its existing RFB listener at 127.0.0.1:5900 and advertised classic VNC authentication; no authentication was attempted during preflight. This authorization does not include settings changes or public exposure.

Development-only inventory: macOS 26.6.2 (25G83), Darwin ARM64; Node 23.10.0, npm 10.9.2, Java 17.0.17, repository-local Maven 3.9.16 and Docker daemon 28.3.0. Container JRE: Temurin 17.0.20.1+1, Linux ARM64. Browser: Chromium 153.0.8010.12, Playwright 1.62.1 on macOS; synthetic/viewport tests do not prove physical keyboard or Safari/Windows/iOS behavior.

The routed investigation/architecture/verification module files were absent; core/project rules were used. Bounded KB retrieval found no applicable exact-project implementation; only relevant PWA privacy/update warnings were reused.

## Backlog status

| Tickets | Current result | Acceptance limit |
|---|---|---|
| RDG-001 | PASS for repo isolation, source inspection and development preflight | Actual targets/tunnel inventory BLOCKED |
| RDG-002 | PASS for official provenance, pinned Java/OS dependencies, javax build/WS, supported-OS VNC-only guacd and isolated ARM64 checks/scans | Unfixed vendor findings, AMD64 execution and actual-host runtime acceptance remain open |
| RDG-003/004 | Current Mac approved for bounded localhost testing; first real view failed with independently reproduced ARD selection; corrected image passes five synthetic security cases; corrected real view retries FAIL with cause UNKNOWN | Protocol fixture is not a real desktop; view-only evidence cannot prove control |
| RDG-005/006/007 | Implemented and locally tested: signed JWT, owner/session/CSRF/intents, leases, read-only enforcement and expiry/logout teardown | Real Access/guacd/Mac path remains BLOCKED by 003/004 |
| RDG-008/009/010 | Implemented and locally tested: focused input, virtual keys, explicit clipboard and truthful responsive UI | Physical key/AltGr/IME/retina and actual platform acceptance BLOCKED |
| RDG-011 | Implemented; Chromium two-tab update/privacy checks PASS | Actual installed/suspended Safari/iOS/Windows PWA acceptance BLOCKED |
| RDG-012 | Metadata-only audit and protected backup/restore implemented; local tests PASS | Actual host backup/recovery custody BLOCKED |
| RDG-013/014/015 | BLOCKED: no approved ingress, second independent target, real controller/recovery matrix or owner handoff acceptance | No deployment or public exposure performed |
| RDG-016 | N/A: optional post-V1 work | No speculative native agent or extra features introduced |

## Verification

- Node: 84 PASS, including the original unchanged 74 reference tests, 9 input tests and 1 atomic-artifact test.
- Java: 38 PASS, no failures/errors/skips; production classes with signed identity and disposable protocol fixtures, including actual HTTP/WebSocket upgrades and live two-end teardown.
- Browser: 11 PASS, 0 JavaScript errors and 0 unexpected console errors; expected offline fetch errors are recorded separately.
- Backup/restore: 3 PASS, including wrong-node/symlink/permission rejection.
- ARM64 container: pinned build PASS; read-only/non-root/noexec runtime initializes SQLite, responds to health, rejects missing JWT with HTTP 401 and refuses missing configuration. No published port or target connection.
- Official-source guacd 1.6.0: four checks PASS: native VNC contract, unreachable-target control/view cleanup and non-root/VNC-only supported-OS inventory. The signed Apache C source with the explicit recorded VNC-password policy is built on pinned Ubuntu 24.04; the published unsupported Alpine 3.18 image is no longer a deployment default. No real VNC desktop or Mac. Earlier daemon tests exposed and fixed pre-handshake browser ownership and terminal error/disconnect cleanup.
- Native authentication policy: 5 synthetic cases PASS and 2 exact-source integrity checks PASS. The first approved current-Mac view attempt failed before display; its ARD-first selection was independently reproduced and corrected using official LibVNCClient APIs. Corrected-image real view retries failed at VIEW_CONNECTION/TARGET_UNAVAILABLE. The final fixed-label diagnostic capture completed but only reported NATIVE_CONNECTION_FAILURE_UNCLASSIFIED; no successful authentication or display was verified. No saved credential remains. See `qa/implementation/LOCALHOST_TEST_REPORT.md`.
- Test-only native diagnostics: 279 classifier/file-safety cases PASS in the pinned compiler and exact production daemon image; 6 Node privacy/provenance/process-status cases PASS; official guacd network-none failure integration PASS. A static reviewer confirmed the capture exit-status fix; this is bounded source review, not release sign-off.
- OS supply chain: 393 exact Ubuntu package records in six ARM64/AMD64 locks; tampered archive digest refusal PASS before installation. AMD64 resolution in an emulator does not prove final AMD64 execution.
- Final ARM64 image scans: attestation-verified Trivy 0.75.0, local Docker source only. Gateway OpenSSL patch resolves six prior findings including a High; final Ubuntu-priority High/Critical and fixed-version counts are zero. All remaining findings retained: gateway 13 Medium/16 Low, guacd 12 Medium/6 Low. Some Medium priorities have High CVSS scores; vendor fix/reachability review remains open before public release.
- Runtime lock: 11 Maven JARs, extracted SQLite libraries and official Guacamole browser asset digests verified. Public-coordinate OSV query returned no advisories; this is not an OS image scan or blanket safety guarantee.
- Compose template parses with fictional operator settings. It has not been deployed.
- Historical handoff integrity: FAIL on untouched main because `MANIFEST.sha256` refers to a missing `.gitignore`; preserved and disclosed rather than concealed.

See `qa/implementation/REPORT.md` and the real-system `qa/acceptance-matrix.csv` for evidence and remaining gates. Task-created temporary servers, browser session, credentials/certificate and debug classes were removed; useful ignored build outputs and Maven cache remain.

## Required next acceptance

The owner has approved bounded localhost tests on the current Mac. Its existing Screen Sharing listener is reachable, but corrected-image VIEW ONLY retries still fail before display with an unclassified native failure. Resolve the local interoperability prerequisite with the owner before another authentication attempt; do not infer a wrong password from this generic result. Production control still requires actual node/domain/Access settings and a six-modifier calibration record. Local pilot approval does not authorize public routing, firewall/Screen Sharing permission changes or reboot. Those changes require their own explicit scope. Then test the second Mac, required controllers, approved external path and recovery scenarios before release.
