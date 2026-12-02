#!/bin/sh
# Per-user autostart for the dial-out agent (docs/20). Installs or removes one LaunchAgent in the logged-in user's GUI
# session; nothing runs as root and no system setting is changed. The agent is started through `open` so macOS attributes
# Screen Recording and Accessibility to the app bundle exactly as a manual launch does. It needs a logged-in desktop
# session: after a reboot the agent starts when this user logs in, not before.
#   sh autostart.sh install /absolute/path/RDGAgentDial.app
#   sh autostart.sh remove
#   sh autostart.sh status
set -eu
label=com.rdg.agent.dial
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
case "${1:-}" in
install)
  app="${2:-}"
  case "$app" in /*.app) ;; *) echo "an absolute path to the .app bundle is required" >&2; exit 2;; esac
  case "$app" in *[\<\>\&\"\']*) echo "unsupported character in the app path" >&2; exit 2;; esac
  [ -x "$app/Contents/MacOS/rdg-agent" ] || { echo "no agent binary in $app" >&2; exit 2; }
  [ -f "$HOME/Library/Application Support/RDG/device.json" ] || { echo "pair the agent first (no device identity found)" >&2; exit 2; }
  mkdir -p "$HOME/Library/LaunchAgents"
  umask 077
  cat > "$plist.tmp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/open</string><string>-W</string><string>-g</string><string>$app</string><string>--args</string><string>--dial</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
PLIST
  plutil -lint "$plist.tmp" >/dev/null
  launchctl bootout "$domain/$label" 2>/dev/null || true
  mv "$plist.tmp" "$plist"
  launchctl bootstrap "$domain" "$plist"
  echo "installed $label for $app"
  ;;
remove)
  launchctl bootout "$domain/$label" 2>/dev/null || true
  rm -f "$plist"
  echo "removed $label (a running agent is not stopped)"
  ;;
status)
  launchctl print "$domain/$label" 2>/dev/null | grep -E "state =|last exit code|runs =" || echo "$label is not loaded"
  ;;
*) echo "usage: autostart.sh install /absolute/path/App.app | remove | status" >&2; exit 2;;
esac
