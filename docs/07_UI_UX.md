# 07 · UI/UX specification

## Design intent
A small utility, not an enterprise monitoring console. Default screen: device name, truthful status, one Open desktop action, keyboard mode and a clear End session action. Hide diagnostics behind a drawer. Use complete English and Simplified Chinese catalogs, selected through App preferences. Device labels, clipboard text and diagnostic codes remain source data. The offline prototype is a design reference and has **no remote-control connection**.

## Screens
| Screen | Required content | Important states |
|---|---|---|
| Access login | Provider-hosted Cloudflare page | OTP/error/denied; not imitated by our app |
| Devices | Target name/type, last checked time, open action | Unverified, checking, reachable, offline, permission denied |
| Connection preparation | Selected target, control/view, keyboard profile | Verifying access, connecting, failed, cancelled |
| Desktop workspace | Display, capture status, full viewport display with an on-demand controls drawer | Connected, view only, input paused, reconnect required |
| Keyboard drawer | Client platform, explicit profile, virtual keys, help | Alt→Command warning, keyboard lock unsupported/denied |
| Clipboard panel | Explicit send/copy text actions and direction | Permission denied, too large, unsupported, cleared |
| Session end | Reason and reconnect or return | User ended, idle, absolute expiry, revoked, network lost |
| Settings/diagnostics | Build/version, nonsecret compatibility facts | No credentials shown, no global dangerous controls |

Device reachability is not the same as a working desktop. Show `Gateway reachable — desktop not tested` when only health is known. Do not label a bookmarked cross-origin node Online based on a locally configured string. Distinguish permission denial from offline.

## Launcher and preferences
The launcher (release 1.6.0) answers three questions in order: which computer, how to connect, open it. Above 680px it has two columns, the device list on the left and the connection panel on the right. At 680px and narrower they stack, and the agreement and Open desktop stay in a bar at the bottom of the screen, so the main action never needs scrolling.

- **Device list.** One row per computer: icon, name, one status word with a colour and a dot, and which computer it is and how its desktop is reached. The whole row is the choice (a native radio button, usable by keyboard). A device that cannot be opened stays listed with the reason and cannot be chosen. Revoke device and Change desktop password sit in the row's menu.
- **Which computer.** The gateway's own computer is named by its configured system: "Gateway Mac" or "Gateway Linux computer".
- **Load.** Under a registered device that is Online, and under the local device when its gateway reports its host, the row shows CPU, GPU, RAM and SSD. A value that cannot be read is N/A, never 0. Without current numbers one line says so. New numbers are written in place: they never close a menu or move the focus.
- **Offered device.** Without a choice the page offers the first registered device that is Online, because its state is known, then the local device, whose desktop is untested. A listed choice stays, also when its device goes offline: the page never moves to another computer by itself. The one exception is the page's own pick of the local device, which gives way to a registered device that comes online while nothing has been chosen or agreed to.
- **Connection panel.** Control or view, picture quality and clipboard are visible; engine and keyboard profile are under Advanced settings, collapsed on every screen size, with the current values shown in its title line.
- **Agreement.** Shared-desktop consent starts unchecked, is asked again when another device is chosen, and remains required. While Open desktop is disabled, the line beside it says what is missing; on phones, where the unticked agreement is right above the button, it appears only when the device is the reason.
- **When access or the gateway is the problem** (release 1.6.1). Each cause needs another step, so the page never mixes them and never blames a device's agent for them. "The agent is not connected" is shown only for a state the gateway itself reported.

| Cause | What the page shows | What helps |
|---|---|---|
| Access ended: its one-hour limit was reached, or the gateway restarted | An information card with the reason; the devices are cleared and the page stops asking | Verify access again, on the same page. The page never renews access by itself |
| The Cloudflare Access sign-in expired | An information card that says so | The same button loads the page, the only way to the sign-in |
| More than ten verifications in a minute | A warning that says so, not a failed verification | Wait a minute, then the same button |
| No usable answer from the gateway | The gateway and its registered devices are Unknown, and its own computer is no longer called reachable. A line under the title says why, also on phones, and each device says that its state could not be checked | Nothing: the page keeps checking and recovers by itself. A launcher that shows neither registered devices nor load is not polled; there Refresh status is used |

Diagnostics and trusted-device management remain secondary actions. Truthful readiness wording is retained (`Gateway reachable — desktop not tested`); no fixture data is included in the deployed launcher.

App preferences is available from the launcher and viewer. It provides System/Light/Dark appearance, English/Simplified Chinese language, capability-aware installation help and explicit update checking. Only `rdg:theme` and `rdg:locale` are added to localStorage; existing keyboard-profile storage is retained. Defaults follow browser language and system appearance. System appearance responds to OS changes; explicit themes also update opaque browser chrome. Language changes update titles, status, accessible labels and dates without translating device names, clipboard text or diagnostic event/reason codes. Opening preferences or changing these controls releases remote input without ending the session.

Installation is offered only after a real `beforeinstallprompt`; installed status comes from standalone display or `appinstalled`. Safari receives its own installation instructions. Unsupported browsers receive an explanation, never a fake install action. Native platform acceptance remains required.

## Workspace geometry
Web release 1.1.1 uses the whole viewport for the connected desktop. The launcher header and inline viewer hint are hidden while connected. A fixed 44×56 CSS-pixel entry at the right edge opens Remote controls; it respects the right safe area and stays available in native fullscreen. This replaces the prior persistent safety header at the owner's explicit request. The viewer is still exempt from smart-hide-on-scroll; its only persistent overlay is the small controls entry.

The native modal right drawer overlays the display without changing its size, fit or pointer geometry. Up to 680 CSS px wide, or with a touch pointer, the same dialog is a full-width bottom sheet with Connection settings collapsed. Its heading/close action and End session footer stay fixed; only middle controls scroll. It holds target/profile, connection/input state, Keys, Clipboard, Release all, scale, fullscreen, pause, diagnostics, optional trusted devices, sign-out and App preferences. Themes/languages and capability-dependent disabled states are retained. Update notices move inside the drawer while connected, with a small entry indicator when an update needs attention, so they do not cover the desktop.

Opening the drawer pauses and releases remote input. Enter/Space, Tab focus confinement, Escape, close and backdrop dismissal are supported. Closing the drawer returns focus to the local entry, never automatically to remote capture; click the desktop to resume. Closing the bottom sheet resumes control, except through Pause input. Nested configuration/clipboard/key dialogs retain the parent drawer, close independently and restore focus to their original control. End, sign-out, expiry and offline cleanup close all modal surfaces and restore launcher controls. Shift+Esc remains the independent pause/release escape while remote capture has focus. The desktop's original aspect ratio may still require letterboxing; full page refers to viewer space rather than stretching remote pixels.

Provide fit-to-window and 100% display modes. Local scaling and remote resolution are distinct controls; disable remote resizing when not supported. Pointer coordinates must account for displayed scale/letterboxing exactly once. Do not zoom the entire UI to fit the desktop.

**Page zoom (owner decision 2026-11-11, applied in 1.6.0).** On phones and tablets every page, including sign-in and offline, stays at scale 1 like an installed app: the viewport meta tag sets `maximum-scale=1, user-scalable=no`. iOS may ignore that for a pinch, so `web/src/page-scale.mjs` also refuses the page pinch in the app and on the offline page (the sign-in page runs no script). Not verified on a real iPhone or iPad. The remote display keeps its own pinch zoom, and browser zoom on computers is unaffected. The known cost is WCAG 2.1 criterion 1.4.4 (resize text) for low-vision users on touch devices; body text and 44px targets are sized to compensate. This replaces the earlier rule against `user-scalable=no`.

## Keyboard safety UX
Show the current mode next to the device, for example `Windows · Left Alt → Command`. Changing it pauses input and releases held keys. Include a warning that OS shortcuts may remain local. Show input status in Remote controls. Its always-reachable entry and Shift+Esc pause path remain available; input is owned only by the focused remote surface.

Always offer End session and Release all. Remote modifier buttons indicate latched state; opening a text box releases them. A dedicated remote app-switch button sends a remote combination; Alt+Tab on the physical keyboard is not guaranteed to do so. The keyboard tester is a development-only, local, ephemeral diagnostic; never attach key logging to the production audit stream.

## Accessibility and responsive acceptance
Minimum primary target about 44×44 CSS px; body text comfortably readable, form controls at least 16px on mobile. Visible focus, semantic buttons/labels, drawer focus management and return focus on close. Respect reduced motion; no critical meaning expressed by color alone. Page zoom on touch devices: see Workspace geometry.

Phone widths 390 and 430, tablet 768/1024, desktop 1440; portrait and landscape; browser zoom 200% on computers; long device names; errors and empty states. Use platform/system fonts, no external font/CDN dependency. Screen-canvas accessibility limitations must be disclosed; the surrounding control UI must remain accessible.

## Prototype contract
`prototype/` runs locally and demonstrates navigation, profile selection and logical key state only. All target statuses are Unverified. The placeholder display is not a mock live Mac screenshot; it explicitly explains that transport is absent. Buttons produce local UI feedback, never system commands. It is not registered as a production service worker and does not simulate a successful OTP login.

## Compact connection diagnostics (1.2.1)

The on-demand controls drawer is capped at 320px (the bottom sheet uses the full width) and keeps its fixed heading/End action. Its quality section, inside Connection settings, shows FPS (client/gateway/remote when available), HTTP RTT in ms, recent-sample stability and bounded troubleshooting advice before picture configuration. Bandwidth/timing detail is collapsible. Live HTTP ping is opt-in, panel-scoped and labeled separately from actual remote interaction delay. Low/unknown FPS on a still or unsupported desktop never implies a network failure. Light/dark and English/Simplified Chinese use the same layout and labels.
