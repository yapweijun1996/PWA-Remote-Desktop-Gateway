# 12 · Operations, maintenance and recovery

## Health model
Health has layers: gateway process ready, authenticated owner access, guacd reachable, VNC reachable, screen/auth success, and interactive control verified. A generic liveness endpoint must not reveal private devices or secrets. Public status should not expose detailed internal addresses. Cross-node launch links remain Unverified until the target is checked through its own authorized path.

## Troubleshooting table
| Symptom | Checks | Do not do |
|---|---|---|
| Access login denied | Exact email allowlist, app hostname and identity configuration | Change policy to Everyone |
| Login succeeds, socket fails | JWT audience/issuer, cookie, Origin, path, one-use intent, proxy upgrade | Put password or bearer token in URL |
| Gateway reachable, no desktop | Target sleep/lock, VNC auth mode, container-to-host route, guacd health | Publish 5900 to Internet |
| Wrong Command behavior | Selected client profile, left/right physical key, calibrated keysym, local reserved shortcut | Globally swap Ctrl/Command |
| Stuck modifier | Stop input, Release all, close upstream, new session | Replay buffered input after reconnect |
| Remote Copy works, local paste does not | Separate clipboard direction and browser permission | Poll clipboard silently |
| Appears online after target stops | Heartbeat age and state projection | Treat configured hostname as liveness |
| Cannot connect after reboot | Runtime/service manager before login, FileVault state, local recovery | Disable FileVault/auto-login without approval |
| Old UI persists | Build ID, worker waiting, safe update state, immutable asset identity | Force-reload active remote sessions |

## Safe support bundle
Include timestamp/timezone, build IDs, versions, coarse error code, node alias, anonymized log sample and test steps. Exclude JWTs/cookies, credentials, raw intent IDs, keys, clipboard, frames, private desktop screenshots, environment dump and full tunnel config. User reviews the bundle before sharing.

## Backup/restore
Back up source repository, signed/pinned build references, sanitized config schema, metadata database if used and runbooks. Secret store backup is separate and encrypted under the owner's control. Do not bake credentials into a zip.

A metadata backup does not preserve live sessions. Restore invalidates sessions and rechecks target hostname/audience, runtime and permissions. Do not clone one machine's identity/Tunnel credentials onto a different desktop and rely on connector load balancing. After restore, run auth-deny, intent-race, view-only and real keyboard smoke tests before public access.

## Maintenance/revocation
Monitor pinned project's official security advisories and runtime dependencies; do not auto-upgrade remote protocol dependencies in production without testing. Avoid automatic restart during an active session unless applying a deliberate emergency revoke. Provide a visible maintenance banner and a clean controlled disconnect.

Local emergency stop must work independently of the web session. Document exact commands for the actual service manager only after verifying installed paths/names. Stop the new gateway/Tunnel route, invalidate memory sessions, rotate compromised credentials through the owner and restore only approved configuration. Keep alternate access until recovery tests pass.

## Multi-device operations (Mac mini, optional registry mode)
- **Deploy a gateway change:** build `web/dist` (`node scripts/build-web.mjs`) and the jar (`./scripts/maven.sh -B -q -f gateway/pom.xml package -DskipTests`) first, because the Dockerfile copies them as they are; then build the image, back up `~/rdg-mac-mini/rdg.env`, set `GATEWAY_IMAGE`, run `docker-compose` with the owner-setup and registry overlays (`-f deployment/compose.owner-setup.yaml -f deployment/compose.registry.yaml`; the old listener-agent overlay `compose.agent.yaml` is no longer used on the Mac mini, so no agent token file is needed), and confirm `/build.json` and a healthy container. The gateway restarts once and ends active sessions.
- **Roll back:** restore the backed-up `rdg.env` and run the same `docker-compose up -d`. The registry database is not changed by a rollback.
- **Revoke a device:** PWA card menu, or `DELETE /api/registry/devices/{id}`. The live connection is dropped at once and the device cannot reconnect; to use that Mac again it must pair with a new code.
- **Agent autostart:** `agent/macos/autostart.sh` installs one per-user LaunchAgent that starts after the user logs in (not at the login window). Keep the app on the internal disk. After rebuilding the agent, the old Screen Recording and Accessibility grants stop working although their switches look on: clear them with `tccutil reset` for that bundle, request again, and have the owner switch both on (see `agent/macos/README.md`).
- **Symptoms:** `SCREEN_RECORDING_NOT_PERMITTED` or `control:false` with `ACCESSIBILITY_NOT_PERMITTED` mean a missing grant; a device stuck `UNKNOWN` means the agent is not connected (check the LaunchAgent and the `/agent/*` Access bypass); `CONTROL_BUSY` means another controller holds the device.
