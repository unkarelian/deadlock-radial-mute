# Deadlock Radial Mute Wheel

A lightweight, pure-VPK Panorama HUD mod for Valve's **Deadlock** that adds a **Tab-Hold Radial Voice Mute Wheel** with character portraits, 1-click Mute Last Speaker, and an offline **Automute List** with clipboard Export & Import.

## Features
- **Zero-Lag Architecture:** Uses cached direct HUD panel handles and an event-driven `CitadelScoreboardToggle` hook instead of DOM tree polling.
- **Hero Character Icons:** Displays circular Deadlock hero portraits (`_mm_psd.vtex`) with live speaking rings and desaturated muted overlays.
- **Tab-Hold Radial Wheel:** Hold `Tab` (`>110ms`) to unlock the cursor and open the centered teammate wheel (with a footer toggle for `KEY: TAB / ALT` and `CLICK / RELEASE` modes).
- **Offline Automute List + Export / Import:**
  - Automatically saves muted players (toggleable `AUTOSAVE: ON/OFF`) and auto-mutes them when matched together (`AUTOMUTE: ON/OFF`).
  - Right-click any teammate slot to pin/unpin them in your Automute List.
  - Click `LIST (N)` on the wheel footer to view/remove saved players, **Copy** an `RM1:...` export code to clipboard, or **Merge / Replace** from a pasted list.

## Build & Install

```bash
python3 tools/build_vpk.py --install
```

Installs to:
`~/.local/share/Steam/steamapps/common/Deadlock/game/citadel/addons/pak24_dir.vpk`
