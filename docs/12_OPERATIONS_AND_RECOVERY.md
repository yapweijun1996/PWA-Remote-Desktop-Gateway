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
| All registered devices turn Unknown together | The reason shown on the page. If access has ended (one hour, or a gateway restart), use Verify access again. Pages up to 1.6.0 blame the agent here: reload them first | Restart, reinstall or pair the agents again |
| The sign-in page appears, but it is unclear whether the gateway behind it runs | On a site with the `/agent/*` bypass, request a path below `/agent/` without signing in: 404 comes from the gateway; 530 with error 1033 means that no tunnel connector runs | Take the 302 to the sign-in as proof that the gateway works |

## Safe support bundle
Include timestamp/timezone, build IDs, versions, coarse error code, node alias, anonymized log sample and test steps. Exclude JWTs/cookies, credentials, raw intent IDs, keys, clipboard, frames, private desktop screenshots, environment dump and full tunnel config. User reviews the bundle before sharing.

## Backup/restore
Back up source repository, signed/pinned build references, sanitized config schema, metadata database if used and runbooks. Secret store backup is separate and encrypted under the owner's control. Do not bake credentials into a zip.

A metadata backup does not preserve live sessions. Restore invalidates sessions and rechecks target hostname/audience, runtime and permissions. Do not clone one machine's identity/Tunnel credentials onto a different desktop and rely on connector load balancing. After restore, run auth-deny, intent-race, view-only and real keyboard smoke tests before public access.

## Maintenance/revocation
Monitor pinned project's official security advisories and runtime dependencies; do not auto-upgrade remote protocol dependencies in production without testing. Avoid automatic restart during an active session unless applying a deliberate emergency revoke. Provide a visible maintenance banner and a clean controlled disconnect.

Local emergency stop must work independently of the web session. Document exact commands for the actual service manager only after verifying installed paths/names. Stop the new gateway/Tunnel route, invalidate memory sessions, rotate compromised credentials through the owner and restore only approved configuration. Keep alternate access until recovery tests pass.

## Multi-device operations (optional registry mode)
- **Deploy a gateway change.** Done this way three times on the second Mac on 2026-12-25, each time with about 1 s without an answer. `PRIVATE` is that computer's folder outside Git with `rdg.env` and the device file.
  1. Run `npm run build` (web, jar, dependency check), then build the image. The Dockerfile copies `web/dist` and the jar as they are, so an old build goes in unnoticed. Tag the image with release and commit, such as `rdg-gateway:1.6.1-48cd1c9`: the web build number stays the same when only the gateway changed, and a reused tag takes the name away from the image needed for a rollback.
  2. Try the image before the switch. Start it on a spare loopback port with the same settings, the device file read-only and throwaway data (`--tmpfs` for `/var/lib/rdg` and `/var/lib/rdg-key`), run the checks of step 4 that need no public address, and stop it.
  3. Copy `rdg.env` to a backup named after the release it belongs to. Change only `GATEWAY_IMAGE`, to the ID of the new image. Then replace only the gateway, with the compose files this computer already uses:
     ```sh
     docker-compose --env-file PRIVATE/rdg.env -f deployment/compose.owner-setup.yaml -f deployment/compose.registry.yaml up -d --no-build --pull never --no-deps gateway
     ```
  4. Check: the container is healthy, `/build.json` names the new release, every served file equals `web/dist`, protected routes refuse a missing, a forged and a header-only identity, the public address leads to the sign-in, and the devices come back Online without touching their agents.
- **What people notice:** the restart ends every desktop session and the access of every open page. A page from release 1.6.1 on says so, and Verify access again brings it back; an older page blames the agent until it is reloaded.
- **Roll back:** copy the backup over `rdg.env` and run the same command. The registry database is not changed by a rollback. If the device file was changed for the new release (for example `localDevice.targetOS`), restore it together with the image.
- **Revoke a device:** PWA card menu, or `DELETE /api/registry/devices/{id}`. The live connection is dropped at once and the device cannot reconnect; to use that Mac again it must pair with a new code.
- **Agent autostart:** `agent/macos/autostart.sh` installs one per-user LaunchAgent that starts after the user logs in (not at the login window). Keep the app on the internal disk. After rebuilding the agent, the old Screen Recording and Accessibility grants stop working although their switches look on: clear them with `tccutil reset` for that bundle, request again, and have the owner switch both on (see `agent/macos/README.md`).
- **Symptoms:** `SCREEN_RECORDING_NOT_PERMITTED` or `control:false` with `ACCESSIBILITY_NOT_PERMITTED` mean a missing grant; a device stuck `UNKNOWN` with "The agent is not connected" means just that on release 1.6.1 and later (check the LaunchAgent and the `/agent/*` Access bypass), while older pages say it also when only their own access has ended; `CONTROL_BUSY` means another controller holds the device.
