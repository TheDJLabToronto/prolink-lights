## TrimUI Brick Pro — standalone unit

### Install the portable bundle

Download `Prolink.Lights-0.1.0-Brick-Pro.zip` from the
[GitHub Releases page](https://github.com/TheDJLabToronto/prolink-lights/releases),
unzip it, and copy the whole `prolink-lights` folder to `/mnt/SDCARD/App/`.
If you are updating, keep your existing `data/` folder. The bundle contains
the Node and Python/pygame runtimes, so the target Brick does not need them
installed separately. That is the **clean install** path for another
aarch64 spruceOS Brick Pro. The same steps are in
[INSTALL.txt](INSTALL.txt).

The Brick Pro can run the **entire application by itself**: the same Node show
engine, PRO DJ LINK client, Nanoleaf/Govee output and a native 1024x768
controller-first UI. It does not need the Mac or Pi running.

- **Install location:** `/mnt/SDCARD/App/prolink-lights` on the Brick.
- **Launch:** open **Apps → Prolink Lights**. It appears beside the other
  Spruce apps. The screen is a full-screen controller UI; there is no browser,
  touch input, or external server involved.
- **Network:** the Brick connects over its own Wi-Fi as virtual CDJ **5**.
  PRO DJ LINK, NFS track analysis from the USB media, all three Nanoleaf
  controllers and Govee are handled locally. The engine is bound to
  `127.0.0.1:4780` and is stopped when the app exits.
- **Portable copy:** `/mnt/SDCARD/App/prolink-lights` contains the complete
  bundle (engine, `node_modules`, Node runtime, Python/pygame runtime, config,
  tokens and UI). Copying that folder reproduces the same show configuration;
  for public sharing use the sanitized release ZIP, which excludes `data/`,
  `logs/` and personal tokens, instead of copying your own data.
- **Stop the old service:** only one virtual CDJ should run at a time. The Pi
  `prolink-lights` service is stopped and disabled while the Brick is the
  lighting engine; don't re-enable it on the same network unless you stop the
  Brick app.
- **Configuration:** `/mnt/SDCARD/App/prolink-lights/data/config.json`
  contains the Pro DJ Link interface (`wlan0`), show defaults, Nanoleaf
  controllers/tokens and Govee settings. Logs are in
  `/mnt/SDCARD/App/prolink-lights/logs/`.
- **Scope:** this Brick UI is tuned for the live show. The same engine still
  contains the simulator/library code used by the Mac/Pi dashboards; the small
  screen focuses on following both playing decks, two stacked scrolling waveforms, the live controls and link
  diagnostics.

### From this Git repository

This folder is the Brick **source**: `app/`, `assets/`, `launch.sh`,
`leds.js`, `config.json` and `controls.json`. A working device bundle also
carries the Linux arm64 Node runtime, the Brick's Python/pygame runtime,
`node_modules` and the engine's generated config. Those platform runtimes are
not checked into Git; use the release ZIP for a clean install, or this section
to update an existing bundle from source.

To update an existing Brick bundle, copy this folder's `app/`, `assets/`,
`launch.sh` and `leds.js`, plus the repository root's `server.js`, `src/`,
`public/` and `package*.json`, into `/mnt/SDCARD/App/prolink-lights`. Keep the
existing `node/`, `py/`, `lib/`, `node_modules/`, `data/` and `logs/` folders
on the device, then relaunch **Apps → Prolink Lights**.

### Brick Pro controls

| Control | Action |
|---|---|
| D-pad left/right | Previous/next theme |
| D-pad up/down (hold) | Brightness down/up |
| Left stick | Manual VJ show — only when no deck is playing or PRO DJ LINK is disconnected |
| Right stick X | Motion speed |
| Right stick Y | Energy / contrast |
| **L2** trigger | Red/blue fast strobe (hold) |
| **R2** trigger | Toggle all-white, then toggle back to visuals |
| **A** | Punch on/off |
| **B** | Blackout on/off |
| **X** | Restream Nanoleaf controllers |
| **Y** (hold) | Reconnect PRO DJ LINK |
| **L1 / R1** | Switch between **DASH** and **SYSTEM** pages |
| **SELECT** | Controls help overlay |
| **START** (hold one second) | Exit to Spruce |

When there is no playing deck — or PRO DJ LINK is disconnected — the left
stick becomes a manual VJ controller. Push it in any direction to send colour
bands through the physical layout (left/right across the fixtures, up/down for
a rainbow waterfall); move it in a circle to rotate the bands. Magnitude sets
the transport speed, and moving cycles through all 18 look families. Centre the
stick to return to the normal idle/paused show. Manual mode yields immediately
when a deck starts playing. Right-stick Y is energy, right-stick X is motion
speed. D-pad up/down is brightness; L2 is a momentary red/blue fast strobe. R2 still overrides everything white, but L2 takes over a white wash while held; blackout remains the highest override.

The header shows PRO DJ LINK, Nanoleaf and Govee state at a glance. The DASH
page has two stacked CDJ lanes: each shows the deck title/status, a scrolling
16-second 3-band waveform with hot-cue flags, and a full-track cue overview.
Both playing decks drive the lights together, blended equally. The right rail
keeps SHOW controls, a one-line LAST ACTIVITY window and CURRENT LOOK (with a
MIXING CDJ 1 + CDJ 2 readout when both files play). The old hot-cue pad menu,
deck cards, activity history and light preview are gone.
SYSTEM shows each controller, Pro DJ Link devices, Govee status and the full
control reference. R2 toggles the all-white performance wash on Nanoleaf
and Govee; blackout still overrides it.

### Automatic light discovery

The Brick app scans the local network for Govee lights automatically and
persists any that answer. Enable **LAN Control** on each Govee light in the
Govee Home app (device settings → LAN Control); it will be adopted without an
IP entry or restart. The app scans again every 20 seconds.

H610A Glide Lively fixtures automatically use their 12 addressable zones and
the hard-edged 27-effect tube bank (Astera/Nanlite-style running, flag, spiral,
chaser, storm, police, paparazzi, firework, welding, TV, disco and more). In
`auto` the two fixtures walk section-specific FX banks every bar and play
complementary effects while following waveform amplitude, bands/onsets, beat,
phrase progress and drops. The SYSTEM page shows each fixture's current FX
name with `AUTO` or `FIXED` beneath it. `tubeFx` (`auto`, `look` or a named
effect) and `zoneMode` (`auto`, `fixed`, `off`) can be selected per device in
the config.

When the show is idle, the companion also discovers Nanoleaf controllers via
SSDP. Hold a new controller's power button for 5–7 seconds to put it in pairing
mode; the app will pair and add it automatically once it is discovered.
Existing controllers are left untouched. Nanoleaf discovery uses the local
network; a controller behind another router cannot be found by SSDP.

### Brick Pro RGB lighting

The app also controls the Brick Pro's built-in ambient RGB zones: rear top
bar, both joystick rings, F1/F2 indicators and shoulder keys. They mirror the
live show palette and pulse on the CDJ beat. Blackout turns them off; R2's
white wash turns them white. The Spruce per-zone RGB brightness settings are
used, and the previous menu LED state is restored when the app exits.

The show engine now has eighteen look families and reads the analysed overview
waveform amplitude at the playhead (not only as a spectrum fallback). Pattern
families change for every bar inside a phrase, selected from rekordbox phrase
section/progress, phrase energy, spectral drive and the waveform amplitude.


