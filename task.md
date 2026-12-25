# Open tasks (written 2026-12-02, updated 2026-12-25)

M0–M2 of the multi-device mode are implemented and reviewed. They were live on the first Mac mini until its address was retired (2026-12-18) and run on a second Mac with its own gateway since 2026-12-25; `context.md` says what runs where. Evidence: [docs/20](docs/20_MULTI_DEVICE_ROADMAP.md). How to add a Mac today: [docs/21](docs/21_ADD_A_MAC.md). Operations: [docs/12](docs/12_OPERATIONS_AND_RECOVERY.md).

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
2. **Verify two Macs on one gateway, ideally on two networks** (RDG-MD-007): pairing, ONLINE, view, control, revoke and re-pair. Record the result in docs/20. The second Mac is no proof of this: it has a gateway of its own, on the same computer. There the owner paired it and opened its desktop; revoke and re-pair were not tried. Do item 6 first.
3. **Verify what is still open** (each NOT VERIFIED today): keyboard input effect, clipboard over the dial-out link, a real reboot with the autostart agent (login required), live clicks of Add device and Revoke in the browser, Safari and iOS, Cloudflare Free plan limits and terms.
4. **M3 Linux agent, M4 Windows agent, M5 hardening** (signed installers, update channel, soak test) as in docs/20.

5. **Load numbers on the second Mac** (added 2026-12-25). Its gateway and page are ready; only the agent is old. A new agent from `48cd1c9` is built on that Mac, not installed.
   - Before installing: have a tested second way to see that Mac's screen. The new build loses Screen Recording and Accessibility, and so does going back to the old one; only the owner can grant them, with the Mac's password.
   - Done when the card shows CPU, GPU, RAM and SSD, and a desktop session opens and accepts input.
6. **Deploy the gateway fixes that are only in source** (`2d6f5e6`: session deadlock, clock, cancelled session; see `context.md`, "Known limits"). The second Mac runs `48cd1c9`, the Ubuntu guest `e2aa0db`. Do this before one gateway serves two Macs: two Macs in session could hang it. Steps: [docs/12](docs/12_OPERATIONS_AND_RECOVERY.md).
   - Done when the fix runs on the live gateway, a desktop session opens, End pressed right after Connect (several times) never makes the next Connect answer `CONTROL_BUSY`, and the Mac comes back after its network was off during a session. The faults need rare timing, so this shows that the release works, not that each fault is gone; for that there are the seven tests in `2d6f5e6`.
   - **BLOCKED** until the owner approves the deployment.
7. **Try in real use what release 1.6.1 could only simulate** (added 2026-12-25): an expired Cloudflare sign-in and a gateway that stays silent for longer. Also open: a desktop session opened from the new page, and a phone over mobile data.

## Open findings of the code review of 2026-12-25
The review of `dd770fb` found 15 problems. Three are fixed (item 6); these 12 are open. "Loopback" means reproduced on one computer with stand-in devices at `dd770fb`; "code reading" means that nobody has seen it happen. All 12 were looked up again in the code of `de3fca8`, not measured again. None can be set off from outside: it takes a signed-in browser, a paired Mac or a network fault.

Gateway, for the next gateway release:

| Where | What goes wrong | Seen | Idea for the fix |
| --- | --- | --- | --- |
| `DeviceHub.isControl` | With clipboard sharing on, copying the word `ended` or `heartbeat` on the Mac ends the session and drops the Mac's link until the agent dials in again | Loopback | Parse the message and compare only its `t` field |
| `AgentPolicy.text` | Pasting text with half an emoji (an unpaired surrogate) drops the Mac's link | Loopback, not from a real browser | Refuse unpaired surrogates |
| `Sessions.endDesktop`, `Desktop.end` | Ending the session of a very slow viewer from another tab, or by signing out, holds up every signed-in request: 4 s at 200 kbit/s. The browser's socket also closes before the session leaves the list, so `/api/session` can say `activeDesktop: true` a little too long (length not measured) | Loopback | End the desktop after releasing the `Sessions` lock, as `tick()` does |
| `DeviceEndpoint.onOpen` | When one Mac stops reading, closing its link freezes the sessions of all Macs on that gateway for 3 to 5 s | Loopback | Close with `VIOLATED_POLICY`, as the channel's own `close()` does; 0.05 s in a trial |
| `DeviceHub.sweep` | The Mac has 5 s to confirm the end of a session. With a slow upload the confirmation waits behind video, so a healthy Mac is dropped and returns seconds later | Loopback, with more waiting video than expected in real use | Restart the 5 s while late video arrives, up to a fixed total |
| `DeviceHub.status` | While somebody watches over a slow network, other browsers can show the Mac as Offline for some seconds | Loopback: 12 s | Count delivered session traffic as a heartbeat, and adjust ONLINE in `docs/08` |

Mac agent. Every new build needs both macOS permissions again, so fix these before the agent of item 5 is installed; the one built from `48cd1c9` still has all three:

| Where | What goes wrong | Seen | Idea for the fix |
| --- | --- | --- | --- |
| `Dialer.connect` | When the network goes silent before the WebSocket is up, the agent waits without a limit, and the Mac can stay offline until the agent restarts | Loopback: still waiting after 60 s | Start the handshake deadline at `connection.start` |
| `Capture.start` | End right after Connect can leave the Mac capturing its own screen until the agent restarts. The pictures do not leave the Mac | Code reading; macOS may stop it by itself | Remember the stop, and stop the capture as soon as its start returns |
| `encoderTimeout` in `Server.swift`, `AgentRelay.handshake` | The agent gives each of its three video encoders 5 s, but the gateway waits 5 s in all. If the first encoder hangs, the others never get a turn, and the page only shows `AGENT_AUTH_FAILED` | Code reading | Keep the three attempts together below the gateway's limit, and give this timeout its own code |

Tests that pass without checking what their names say:

- `DeviceHubTest.deliveredSessionTrafficIsAcknowledgedAtABoundedRateAndSilenceNeverIs`: call `hub.sweep()` after the clock moves. Today a receipt sent by the timer would go unnoticed.
- `agent/macos/test/dialer-liveness.mjs`, last step: set `holdPongs` back to `false` and wait for an answered ping before `silent = true`. Today it passes even without the silence.
- `DeviceSessionGatewayTest.aSlowViewerDelaysThePongButTheDeviceIsToldTheLinkIsAlive`: stop the viewer completely, with a gate as in `AgentGatewayIntegrationTest`. Today it passes with a fast viewer too.

## Small cleanups
- Some help texts in `web/src/i18n.mjs` still say "Mac" when the gateway's computer runs Linux, for example `credential.help`.
- The address of the first Mac's gateway is retired, but its DNS record and its Cloudflare Access applications still answer (seen 2026-12-25: 302 to the sign-in, error 1033 behind it). Remove them, or bring the gateway back: owner decision.
- System Settings, Screen Recording still lists a stale "RDGAgent" row from the retired listener agent; remove it with the minus button.
- Old environment backups in `~/rdg-mac-mini/`: `rdg.env.bak-m1-*`, `bak-m2-*`, `bak-retire-*`, `bak-review-*`, `bak-notoken-*`. Keep the newest until the installer work lands, then prune.
- Unused: `.tools/agent/flags` and `.tools/agent/windows` (not part of the listener agent; check before deleting).
- The first real pairing codes appear in the history of commit 003eace (already used and expired, noted in PR #1).
- The brief UNKNOWN after a session ended was never reproduced; the serialized-write fix is the likely cause but this is not confirmed.

## First Mac mini (state of 2026-12-02; address retired on 2026-12-18)
- Gateway image `sha256:193a25623fcdeeb3c0f4296e0883ee8a39a154a80f87df5e1d84c1bcea0fc8d7`, started with the owner-setup and registry compose files only (no listener-agent overlay, no token file).
- Agent: `~/Applications/RDG/RDGAgentDial.app`, LaunchAgent `com.rdg.agent.dial`, device "Mac mini (dial-out)", identity in `~/Library/Application Support/RDG/device.json`.
- Cloudflare Access: Bypass application `remote-mini.yapweijun1996.com/agent/*` (the original application is unchanged). Rollback is deleting the bypass application.
- Rollback of the last deployment: restore `~/rdg-mac-mini/rdg.env.bak-notoken-1796207694` and run the same compose command with the agent overlay.
- After rebuilding the agent: clear its stale privacy entries and grant again (see `agent/macos/README.md`).
