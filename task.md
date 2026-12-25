# Open tasks (written 2026-12-02, end of day)

State of `main` at this point: M0–M2 of the multi-device mode are implemented, reviewed and live on the Mac mini. Evidence: [docs/20](docs/20_MULTI_DEVICE_ROADMAP.md). How to add a Mac today: [docs/21](docs/21_ADD_A_MAC.md). Operations: [docs/12](docs/12_OPERATIONS_AND_RECOVERY.md).

## Owner decisions needed first
| ID | Question | Why it matters |
| --- | --- | --- |
| D5 | Buy an Apple Developer account (about 99 USD a year) for signing and notarization? | Without it a downloaded app is blocked on first open (right-click, Open), and every rebuild invalidates the Screen Recording and Accessibility grants. With it the grants survive updates |
| D5b | Schedule a Windows agent (M4)? | Large work: it does not exist yet. A code-signing certificate is a further yearly cost. Lock screen and UAC need a service design |
| D6 | Personal devices only, or company devices too? | AGENTS.md does not authorize company-device enrollment |

## Next work (suggested order)
1. **Mac installer (.dmg), smallest useful version (M5, unsigned first)**
   - Acceptance: download, drag to Applications, first launch shows a small window for the gateway address and pairing code (no terminal), the app registers its own login autostart, and a permissions screen shows granted / not granted with a button that opens the right System Settings page.
   - Limits that cannot be removed: the person at that Mac must switch on Screen Recording and Accessibility and enter their password.
   - Evidence needed: a clean second Mac goes from download to ONLINE using only the UI.
2. **Verify on a second Mac, ideally on another network** (RDG-MD-007): pairing, ONLINE, view, control, revoke and re-pair. Record the result in docs/20.
3. **Verify what is still open** (each NOT VERIFIED today): keyboard input effect, clipboard over the dial-out link, a real reboot with the autostart agent (login required), live clicks of Add device and Revoke in the browser, Safari and iOS, Cloudflare Free plan limits and terms.
4. **M3 Linux agent, M4 Windows agent, M5 hardening** (signed installers, update channel, soak test) as in docs/20.

5. **Load numbers on the second Mac** (added 2026-12-25). Its gateway and page are ready; only the agent is old. A new agent from `48cd1c9` is built on that Mac, not installed.
   - Before installing: have a tested second way to see that Mac's screen. The new build loses Screen Recording and Accessibility, and so does going back to the old one; only the owner can grant them, with the Mac's password.
   - Done when the card shows CPU, GPU, RAM and SSD, and a desktop session opens and accepts input.
6. **Deploy the gateway fixes that are only in source** (session deadlock, clock, cancelled session; see `context.md`, "Known limits").

## Small cleanups
- Some help texts in `web/src/i18n.mjs` still say "Mac" when the gateway's computer runs Linux, for example `credential.help`.
- System Settings, Screen Recording still lists a stale "RDGAgent" row from the retired listener agent; remove it with the minus button.
- Old environment backups in `~/rdg-mac-mini/`: `rdg.env.bak-m1-*`, `bak-m2-*`, `bak-retire-*`, `bak-review-*`, `bak-notoken-*`. Keep the newest until the installer work lands, then prune.
- Unused: `.tools/agent/flags` and `.tools/agent/windows` (not part of the listener agent; check before deleting).
- The first real pairing codes appear in the history of commit 003eace (already used and expired, noted in PR #1).
- The brief UNKNOWN after a session ended was never reproduced; the serialized-write fix is the likely cause but this is not confirmed.

## Where things are now (Mac mini)
- Gateway image `sha256:193a25623fcdeeb3c0f4296e0883ee8a39a154a80f87df5e1d84c1bcea0fc8d7`, started with the owner-setup and registry compose files only (no listener-agent overlay, no token file).
- Agent: `~/Applications/RDG/RDGAgentDial.app`, LaunchAgent `com.rdg.agent.dial`, device "Mac mini (dial-out)", identity in `~/Library/Application Support/RDG/device.json`.
- Cloudflare Access: Bypass application `remote-mini.yapweijun1996.com/agent/*` (the original application is unchanged). Rollback is deleting the bypass application.
- Rollback of the last deployment: restore `~/rdg-mac-mini/rdg.env.bak-notoken-1796207694` and run the same compose command with the agent overlay.
- After rebuilding the agent: clear its stale privacy entries and grant again (see `agent/macos/README.md`).
