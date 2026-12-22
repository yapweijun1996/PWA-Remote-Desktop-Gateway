# PWA Remote Desktop Gateway

An implemented local pilot: vanilla JavaScript PWA, authenticated Java gateway and the official Apache Guacamole transport. In the single-device mode each approved personal Mac gets its own independent node and hostname; the optional multi-device mode below serves registered Macs from one hostname. Cloudflare Access supplies email OTP; the gateway verifies the signed assertion, exact owner, app session and one-use WebSocket intent.

`main` contains the implementation: the Java gateway, the PWA, the macOS host agent and the optional multi-device registry. The original handoff/prototype is preserved at `96bc133`. This checkout keeps existing host services untouched. See [the 2026-10-03 revalidation report](qa/implementation/RESTORED_IMPLEMENTATION.md) before relying on historical deployment receipts.

**Release acceptance is not complete: [the acceptance matrix](qa/acceptance-matrix.csv) has no PASS row (its rows are BLOCKED or FAIL).** Real-device use has been observed only in part: multi-device mode is live on one Mac, with video, pointer input and revoke checked through the public origin ([docs/20](docs/20_MULTI_DEVICE_ROADMAP.md)). Over built-in Screen Sharing (VNC), modifier keys and controller-to-Mac clipboard [failed on the owner's Mac](qa/implementation/mac-input-diagnosis-20261004/REPORT.md). Keyboard input effect and clipboard over the dial-out link, Safari/iOS, a second network and a real reboot are NOT VERIFIED; Windows controller and sleep acceptance have not passed. The test protocol peer and HTTPS test edge are explicitly disposable fixtures. They are excluded from the production JAR/image and cannot prove Mac compatibility.

## Build and verify

Use Java 17 and Node 22 or newer. No frontend npm runtime dependencies or CDN assets are required.

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run test:backup
```

`npm test`: the handoff's reference tests, production input tests and repository integrity/contract tests. The Maven build runs actual gateway unit/integration tests: signed JWTs, HTTP/API policy, real javax WebSocket upgrades to an official-protocol fixture, replay/ownership, view-only abuse, live deadline/logout teardown and maintenance locking. `gateway/dependencies.lock.json` verifies the resolved runtime coordinates and JAR digests.

Build outputs: `gateway/target/rdg-gateway.jar` and `web/dist/`. `qa/implementation/restored-artifacts.json` records the source/output/evidence identities of the 2026-10-03 restoration and is what `npm run verify:artifacts` checks; source files have changed since, so it does not describe the current tree. `qa/implementation/artifacts.json` is the historical pilot ledger.

Browser regression uses a separately installed Playwright library and Chromium, with no `@playwright/test` dependency:

```sh
npm run test:browser
```

Optional paths: `RDG_PLAYWRIGHT_MODULE` points to an existing Playwright module, and `RDG_TEST_CHROMIUM` to an existing Chromium executable. The launcher generates temporary test credentials/certificate, starts loopback-only fixtures, checks the production UI and two-tab worker update, then removes its temporary resources. Sanitized results are in `qa/implementation/`; fixture screenshots are in `output/playwright/`.

## Configure and operate

See [deployment/README.md](deployment/README.md). Startup refuses missing/placeholder Access settings, unknown target configuration, permissive/symlinked secrets or absent explicit modifier calibration. Browser requests cannot select an upstream host, protocol, port or password. The app provides no local OTP/authentication bypass.

```sh
docker build --platform linux/arm64 -t rdg-gateway:reviewed .
docker build --platform linux/arm64 -f deployment/Guacd.Dockerfile -t rdg-guacd:reviewed .
RDG_TEST_IMAGE=rdg-gateway:reviewed npm run test:container
RDG_TEST_IMAGE=rdg-gateway:reviewed RDG_TEST_GUACD_IMAGE=rdg-guacd:reviewed npm run test:official-guacd
npm run test:os-lock
```

The verified ARM64 images use pinned JRE/Ubuntu bases and locked Ubuntu packages. Guacd is built from signed, unchanged Apache 1.6.0 source with only VNC enabled; the published Alpine 3.18 image is excluded from deployment defaults because its OS is unsupported. Local scans and remaining vulnerabilities are recorded in the report. The build and test commands above do not deploy or change Tunnel/Access policy, Screen Sharing or the firewall; later owner-approved deployments and changes are recorded in [docs/20](docs/20_MULTI_DEVICE_ROADMAP.md) and `qa/implementation/`. `deployment/compose.blueprint.yaml` remains an operator-filled, approval-gated template; it requires both reviewed image identities, publishes only gateway port 32120 on loopback and never guacd/VNC.

## Evidence and limits

- [PROGRESS.md](PROGRESS.md): backlog IDs, worktree/authority record and remaining gates.
- [qa/implementation/REPORT.md](qa/implementation/REPORT.md): exact local validation and limitations.
- [qa/acceptance-matrix.csv](qa/acceptance-matrix.csv): production release gates; fixture checks are not promoted to real-device passes.
- [docs/17_IMPLEMENTATION_AND_OPERATIONS.md](docs/17_IMPLEMENTATION_AND_OPERATIONS.md): implementation decisions, configuration, lifecycle, deployment/recovery and acceptance procedure.
- [web/vendor/provenance.json](web/vendor/provenance.json): Guacamole artifact source, SHA256 and verified Apache signing key.

The original `.md` specification, prototype and reference modules remain design inputs. `npm run preview` opens the explicitly labelled design prototype. `MANIFEST.sha256` describes the untouched handoff. `npm run verify` and `npm run verify:handoff` verify its pinned Git revision `96bc133`, preserving the original hashes. They do not verify this implementation; use the dependency and artifact commands for that. Calling `node scripts/verify-pack.mjs` without `--handoff` still checks the physical checkout and correctly refuses this intentionally modified tree.

## Owner-approved desktop setup and remembered browsers

The optional OWNER_SETUP mode adds authenticated web provisioning of an AES-GCM encrypted VNC credential and revocable 365-day trusted browsers. See [the setup contract](docs/18_OWNER_SETUP_AND_TRUSTED_DEVICES.md) and [the first deployment receipt](qa/implementation/owner-setup-deployment.json) (historical, superseded). Trust is disabled by default; its Access/Tunnel migration is a separate explicit deployment boundary. Successful setup does not establish real Mac keyboard/browser acceptance.

## Multi-device mode (optional)

With `RDG_DEVICE_REGISTRY_ENABLED=true` the PWA lists devices the owner paired, shows ONLINE/OFFLINE/UNKNOWN, adds a device with a one-time pairing code and revokes one. A macOS agent started with `--dial` connects out to the gateway, so no inbound port or per-device tunnel is needed; one hostname and one Tunnel serve every device. Status: M0–M2 are implemented for macOS and live on one Mac; Linux and Windows agents are not started. See [docs/20](docs/20_MULTI_DEVICE_ROADMAP.md) for the design, decisions and dated evidence, [agent/macos/README.md](agent/macos/README.md) to build, pair and autostart the agent ([docs/21](docs/21_ADD_A_MAC.md) is the step-by-step for another Mac), and [docs/12](docs/12_OPERATIONS_AND_RECOVERY.md) for deployment, rollback and revoke. Keyboard input, clipboard, a real reboot, Safari/iOS and a second network are NOT VERIFIED.

Open tasks and owner decisions: [task.md](task.md).
