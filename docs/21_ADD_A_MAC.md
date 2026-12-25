# 21 · Add another Mac to the gateway

Applies to multi-device mode (`RDG_DEVICE_REGISTRY_ENABLED=true`, see [docs/20](20_MULTI_DEVICE_ROADMAP.md)). Only a macOS agent exists today; Windows and Linux are not started. Install only on computers you own or are authorized to control.

## Requirements
- Apple silicon Mac (the build targets `arm64`), macOS 13 or newer, Xcode command line tools (`xcode-select --install`).
- The Mac can reach the gateway that should list it. Below, `https://GATEWAY` stands for its address, the one you sign in to. No Cloudflare client, VPN or open port is needed: the agent connects out. (This page used to name the address of the first Mac mini, which is retired.)
- If that gateway already has a registered Mac, its build must contain `2d6f5e6` (on `main` since 2026-12-25). An older gateway can hang when one Mac reconnects while the other Mac's session ends, and then answers nobody until it is restarted.
- Someone at that Mac, because macOS asks for the user's password when Screen Recording and Accessibility are switched on.

## Steps
1. **Pairing code (any browser):** sign in to the gateway, choose Add device, enter a label, target macOS, Create. The 10-character code is valid 10 minutes and works once.
2. **Get the code (on the new Mac):** `git clone https://github.com/yapweijun1996/PWA-Remote-Desktop-Gateway` and `cd` into it.
3. **Build the agent into the internal disk:**
   ```sh
   RDG_AGENT_BUNDLE_ID=com.rdg.local.agent.dial RDG_AGENT_APP_NAME="RDG Agent Dial" RDG_AGENT_APP_DIR=RDGAgentDial.app sh agent/macos/build.sh "$HOME/Applications/RDG"
   ```
4. **Pair:** run the command below and type the code at the prompt (the code is never put on a command line). The prompt wants the 10-character code from the gateway page, not a password of this Mac. It stores the device identity in `~/Library/Application Support/RDG/device.json` (mode 0600).
   ```sh
   "$HOME/Applications/RDG/RDGAgentDial.app/Contents/MacOS/rdg-agent" --pair --gateway https://GATEWAY
   ```
5. **Grant permissions:** `open -n -g "$HOME/Applications/RDG/RDGAgentDial.app" --args --request-permissions`, then in System Settings switch on Screen Recording and Accessibility ("Device Control and Data Access") for RDGAgentDial. If the entry does not appear, add the app with the plus button.
6. **Autostart:** `sh agent/macos/autostart.sh install "$HOME/Applications/RDG/RDGAgentDial.app"`. It starts when that user logs in, not at the login window.
7. **Check:** the gateway page lists the device and shows ONLINE within about 10 seconds. `sh agent/macos/autostart.sh status` shows the LaunchAgent running.

## Notes
- `ready` with `control:false` and `ACCESSIBILITY_NOT_PERMITTED` means only Screen Recording was granted. `SCREEN_RECORDING_NOT_PERMITTED` means neither works for this build.
- Rebuilding the app invalidates both grants even though the switches look on; follow the reset steps in `agent/macos/README.md`.
- A locked Mac still needs its own login: OTP sign-in to the gateway does not unlock macOS.
- Revoke from the device card menu; the Mac must pair again with a new code to return. To remove the agent: `sh agent/macos/autostart.sh remove`, quit the app, delete the bundle and `~/Library/Application Support/RDG/`.
- A second network (RDG-MD-007), keyboard input and clipboard over this link are NOT VERIFIED.
