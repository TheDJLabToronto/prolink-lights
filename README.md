# Prolink Lights

A macOS / Raspberry Pi / TrimUI Brick Pro companion that reads the **rekordbox analysis of the
track a CDJ is playing**, tracks the performance over **PRO DJ LINK**, and
turns a **Nanoleaf** installation into a dynamic, music-aware light show —
with no microphone or audio capture.

It knows the beat grid, phrases, hot cues and track position. That means the
lights can hit the beat, follow sections and drops, flash a cue's own colour
when the DJ jumps to it, warp into a "tape rewind" during a spin-back, and
breathe differently in an intro, chorus or outro.

```
rekordbox USB export              CDJ-3000 / XDJ / CDJ-NXS2           Nanoleaf
export.pdb + ANLZ DAT/EXT  ──►  status + beat + 30 ms position ──►  20 Hz panel colours
         │                              │                              (extControl v2 UDP)
         └────── analysis ──────────────┴──── show engine ────────────┘
```

> Unofficial and independent. Not affiliated with AlphaTheta/Pioneer DJ,
> rekordbox or Nanoleaf. `CDJ`, `rekordbox`, `PRO DJ LINK` and `Nanoleaf` are
> trademarks of their respective owners.

## Quick start from GitHub

All three versions share this one repository and the same show engine.

```bash
git clone https://github.com/TheDJLabToronto/prolink-lights.git
cd prolink-lights
npm ci
```

- **macOS:** build the app with `bash scripts/build-app.sh`, then open
  `dist/Prolink Lights.app`. A prebuilt macOS arm64 app is available on the
  [GitHub Releases page](https://github.com/TheDJLabToronto/prolink-lights/releases).
- **Raspberry Pi:** install over SSH with
  `PI_HOST=pi PI_USER=YOUR_PI_USER PI_START=0 bash scripts/install-pi.sh`.
  See [Run on a Raspberry Pi](#run-on-a-raspberry-pi) for the service and
  config details.
- **TrimUI Brick Pro:** download `Prolink.Lights-0.1.0-Brick-Pro.zip` from the
  [releases page](https://github.com/TheDJLabToronto/prolink-lights/releases),
  unzip it, and copy the `prolink-lights` folder to `/mnt/SDCARD/App/` on the
  Brick. It is a complete portable bundle and does not need a Mac or Pi on the
  network. See [brick/README.md](brick/README.md).

![Prolink Lights simulator dashboard](docs/screenshots/dashboard-upgraded-sim.png)

![Prolink Lights live with all three controllers — 76 light panels](docs/screenshots/dashboard-three-controllers.png)

## TrimUI Brick Pro — standalone unit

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
  tokens and UI). Copy that whole folder to `/mnt/SDCARD/App/` on another
  Brick Pro and launch it from Apps. It will use the same show configuration.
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

Govee lights on the local network are discovered automatically and added to
the config; enable **LAN Control** on each fixture in Govee Home. Govee's
broadcast discovery cannot cross routers. When the show is idle, the Brick
companion also auto-discovers Nanoleaf controllers and pairs a new one when its
power button has been held for pairing mode.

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

![Prolink Lights on a TrimUI Brick Pro](docs/screenshots/brick-pro-dashboard.png)

![Brick Pro white wash](docs/screenshots/brick-pro-whitewash.png)

## What is in this build

- **Live mode** — joins the LAN as a virtual CDJ, discovers players/mixers,
  receives status, beat and (on CDJ-3000+) absolute-position packets, looks up
  the playing track on the player's USB media, and renders lights.
- **Simulator mode** — plays a track from a mounted rekordbox USB export with
  real analysis, so the show can be rehearsed without CDJs. Hot cue pads,
  waveform seeking, 4-bar loop and spin-back are all triggered from the
  dashboard. If a track has no hot cues, the simulator creates clearly-labelled
  temporary demo cues from its phrase analysis; those never affect LIVE mode.
- **Nanoleaf output** — three controllers currently live (33 + 24 + 19 = 76
  addressable light panels), each with its own OpenAPI
  token and real panel geometry. The dashboard combines all connected
  controllers into one layout/output. `extControl v2` streams at 20 Hz
  normally and switches to 30 Hz while a loop, spinback or scrub is active,
  sending to UDP 60222 with the protocol-correct **8 bytes per panel** (2-byte id, R/G/B/W,
  2-byte transition). A common 9-byte stride bug was fixed; it desynchronised
  every panel after the first, which is why only a few lights used to change.
  On quit or Stop Stream each controller's previous native effect is restored.
- **Show engine** — eighteen deterministic look families selected per
  phrase/section (`ripple`, `helix`, `prism`, `bloom`, `groove`, `storm`,
  `scan`, `rise`, `rain`, `wave`, `shutter`, plus the newer `spiral`, `orbit`,
  `tunnel`, `bars`, `starburst`, `diagonal`, `zigzag`), track-specific
  palettes from lighting bank + musical key + title, and section choreography
  driven by rekordbox phrases: Intro bloom, Up build-up with accelerating
  chase and fill ramp, Chorus peak, Down de-escalation, Bridge drift, Verse
  groove, Outro fade. The analysed **overview-waveform amplitude** is sampled
  at the playhead even when high-resolution PWV7/spectrum data is present; it
  joins phrase energy and the band onsets to select/colour the pattern. The
  phrase programme now changes look every bar, alternating the original
  anchors with amplitude-driven families, so a 16-beat phrase gets four
  different patterns. Real 3-band PWV7 analysis (low/mid/high) is retained at
  ~50 Hz per track and sampled at the playhead; local window onsets drive kick
  impacts, vertical wave movement and high-end sparkle/shutter hits. Vertical
  look families (`scan`, `rise`, `rain`, `wave`, `shutter`, and the new
  amplitude families) move through the real per-controller local X/Y geometry.
  Cue hits leave a 7-beat accent, drops hold an alternate palette for ~5 s,
  and spin-back, loop, jump, pause and blackout remain distinct overlays. All
  76 panels on the three live controllers are addressed every frame.
- **White wash** — the Brick's **R2** trigger toggles an all-white output
  (Nanoleaf + Govee) and toggling again restores the current visuals. The
  override is live-only (not persisted), and blackout still has priority.
- **Brick Pro ambient RGB** — the standalone Brick build also drives the
  handheld's own six LED zones (rear top bar, dual joystick rings, F1/F2
  indicators and shoulder keys). They are painted from the live show palette
  and pulse on the CDJ beat, follow blackout and the R2 white wash, start with
  the app, and restore Spruce's menu colours on exit. The existing Spruce
  per-zone LED brightness settings are respected.
- **Automatic deck following** — the show follows the deck that is actually
  playing / on-air from PRO DJ LINK status; cueing or loading another deck
  does not steal focus, and there is no manual deck selection to manage. When
  the playing deck stops, another playing deck (or the next deck to start)
  takes over automatically.
- **Govee companion lights** — LAN control (UDP 4003) drives configured or
  discovered Govee fixtures alongside the Nanoleaf. Single-zone fixtures get
  continuous pulse/chase/wave/sweep/spark/drift/shimmer/ambient animations
  from the same palette, energy and spectrum. **H610A Glide Lively fixtures
  use all 12 addressable LAN zones** and a hard-edged tube-effect bank of 27
  programmes modelled on the Astera Titan Tube and Nanlite PavoTube II, from
  practical Storm/Police/Paparazzi/Firework/Fire effects to running, flag,
  spiral, chaser, marching and driver patterns. `tubeFx: "auto"` walks a
  section-specific bank every bar, offsets the two fixtures so they play
  complementary effects, and follows waveform amplitude, low/mid/high bands,
  onsets, beat, phrase progress/fill and drops. `tubeFx` can instead be
  `look` or a named FX; `zoneMode` remains `auto`/`fixed`/`off`. Effects use
  hard palette hits rather than slow crossfades. Backspin, loop and L2
  strobes override the wash for performance moments. The dashboard can
  optionally use an existing Govee cloud API key to locate LAN IPs for lights
  behind a second router; the live show itself stays local.
- **Dashboard** — live waveform with phrase regions + cue markers, deck cards,
  cue pads, shape-accurate Nanoleaf panel preview with one cluster per
  controller, selected look name, theme/energy/brightness controls, controller
  list and pairing/diagnostics, and Govee device status. Everything for the
  live show runs locally; the
  optional cloud-assisted Govee IP finder is the only cloud request and only
  runs when you press **FIND VIA CLOUD**.

## Open the app

1. Build the app from the checkout if you do not have a packaged release:
   `bash scripts/build-app.sh`, then open `dist/Prolink Lights.app`.
2. macOS may ask for **local network** access — allow it. The first time you use
   the simulator it may also ask for **removable-volume** access for the USB
   stick — allow that too. (Live mode does not read the USB directly, so the
   system prompt normally only appears when you open the simulator library.)
   USB I/O is isolated in a worker thread, so a pending permission prompt can
   never stall the live lighting loop.
3. Nanoleaf: press **FIND** (or type its IP), hold the controller power button
   for 5–7 seconds, then press **PAIR NEW LIGHT**. The token is stored in
   `~/Library/Application Support/Prolink Lights/config.json` and the app
   starts external control automatically.
4. Connect the CDJs and this Mac to the same Wi-Fi/switch/subnet. Play a track
   from a rekordbox-exported USB stick. The deck cards and waveform appear with
   the first status packet containing a track ID.
5. **Govee**: in the Govee Home app open each light → settings → turn on
   **LAN Control**. If the lights are on this Mac's local LAN segment, press
   **FIND LAN LIGHTS**. If they sit on a routed/double-NAT network, open
   **Cloud-assisted LAN find**, paste a Govee API key, then press
   **FIND VIA CLOUD** while the music is paused — the app briefly assigns each
   LAN-enabled light a temporary colour, finds its IP, and restores it. Lights
   whose LAN Control is still off cannot be controlled at show speed and are
   listed in the cloud status line.

The window can be closed while the light show keeps running. Use **⌘Q** (or the
menu bar / dock menu) to actually quit; quitting sends SIGTERM to the bundled
server so the Nanoleaf is returned to its previous effect.

## Nanoleaf requirements

- A controller that supports the Local OpenAPI and External Control
  (`extControl`): current Shapes, Canvas, Lines, Elements and Light Panels
  generally do. Matter-only Essentials bulbs do not expose this API.
- The Mac and Nanoleaf must be reachable on the same LAN **or** routed by one of the options below (client isolation off).
- **Separate router / double NAT:** broadcast discovery (SSDP/mDNS) does not cross a router. If the Nanoleaf Wi-Fi is served by a second router plugged into the main router:
  1. *Best:* put the second router in **Access Point (bridge) mode**. Its Wi-Fi still works, but devices get main-LAN addresses and discovery works. (A router plugged into another router is a separate network by default, not a bridge.)
  2. *No router change:* use a second network interface on the Mac (for example Ethernet to the CDJ router and Wi-Fi to the Nanoleaf router), choose the CDJ interface under Pro DJ Link settings. Discovery scans all active local `/24` interfaces; Nanoleaf traffic follows the macOS route.
  3. *Port-forward:* on the second router forward **TCP 16021** and **UDP 60222** to the Nanoleaf (or DMZ it), then enter the second router's WAN address as the Nanoleaf IP. Discovery will not find it; manual IP is required.
- The app's own ROUTE to a separate subnet has to exist; no program on the main LAN can magically reach a device hidden behind NAT without one of these.
- `FIND` uses SSDP plus a small port-16021 probe of the local `/24`; if your
  network blocks those, type the controller's IP shown in the Nanoleaf app.
- Multiple controllers are supported. The three on the current network were
  paired by holding each controller's power button 5–7 s and are now all live
  (see the controller list in the dashboard). The header shows
  `N/N controllers · X light panels · Y streaming` and each cluster is
  labelled in the preview. To add another later, use **PAIR / ADD LIGHT** or
  `scripts/pair-watch.js` without replacing existing controllers.
- The app negotiates the model-specific stream protocol automatically:
  **NL22 Light Panels → extControl v1, 1-byte panel ids, UDP 60221** (the port
  comes back in the PUT response); **NL42 Shapes/Canvas/Lines/Elements →
  extControl v2, 2-byte panel ids, UDP 60222**. This is why the older panels
  did not follow v2 frames even though the controller accepted the setup
  request. The controller list shows the model and protocol (`NL22 · v1`,
  `NL42 · v2`).
- Pairing instructions: press **FIND**, select the controller IP, hold its power
  button 5–7 s, then **PAIR / ADD LIGHT**. On a Light Panels controller the
  layout includes a controller/power module; those non-light entries and panel
  id 0 are excluded from both the preview and UDP frames.
- UDP frames use a 0s transition so the controller does not add a 100ms fade; the 20 Hz / 30 Hz frame cadence supplies the smoothing.
- **If a Light Panels controller goes dark while still on Wi-Fi:** press
  **RESTREAM CONTROLLERS** in Connections. NL22 (v1) panels occasionally need
  external control re-asserted after a network or app restart; the app now does
  one automatic re-assert a few seconds after starting the stream and offers
  this manual recovery button. It re-sends only the extControl command, so the
  other controllers keep streaming.

## DJ-link notes

- The app announces itself as virtual CDJ **5** by default. If you run six
  CDJs, or already have an ID conflict, choose another number under
  **Connections → Pro DJ Link → Virtual CDJ settings**.
- **CDJ-3000 / 3000X** send absolute playhead packets about every 30 ms. Hot
  cues, loops, spin-backs and scratch moves are detected from those position
  discontinuities/velocities; position is extrapolated between packets.
- **CDJ-2000NXS2 / XDJ / older players** do not send absolute position. The
  fallback follows the 5 Hz status packet's beat count and the analysed beat
  grid. It still tracks the beat, phrases and overall position, but hot-cue and
  spin-back identification is coarser (and depends on hot cues being present
  in the USB analysis).
- **Hot cues** are recognised when a position jump lands on a saved cue from
  the track's ANLZ `.EXT` file (`PCO2`), within a tolerance related to beat
  length. The cue's RGB/comment (or the pad's default palette colour) drives
  the burst. If a jump does not land on a cue, it is shown as a generic jump.
- **Spin-backs** are identified from a sustained negative playhead velocity,
  not from a single packet. They produce a reverse "rewind" look and hold off
  phrase/drop events until forward playback resumes.
- The app reads the **Device Library** database from USB media (via NFS from
  the player that owns the media) and the raw `.EXT` analysis (`PSSI` phrases
  and `PCO2` cues) on demand. `export.pdb`/`exportLibrary.db` remain on the
  stick, untouched.
- **Do not run rekordbox in Link Export mode on the same Mac at the same time**
  as the app in LIVE mode: rekordbox binds the same DJ-link UDP ports. Export
  to USB and play from the players, or run the app on a second Mac on the same
  network. Link-export / streaming tracks have no locally readable ANLZ file,
  so the app can show metadata/BPM but may not get phrases and cues for them.
- Track audio is never captured, decoded or sent to the cloud.

## Simulator notes

- USB library browsing is implemented for the rekordbox 7 **OneLibrary**
  `exportLibrary.db` (SQLCipher). The simulator reads that database, the
  USBANLZ `.DAT`/`.EXT` files, and renders the show without any DJ hardware.
- Use **Choose a track from USB…**. If the library is not open yet, the app
  will request removable-volume access; if macOS denies it, grant access in
  **System Settings → Privacy & Security → Files and Folders** and press
  **RESCAN USB**.
- With the simulator in focus: play/pause, click the waveform to seek, click
  a label letter `A`–`H` or press `1`–`8` for cues, `LOOP` for a 16-beat loop,
  `DROP` to jump to the first chorus, and `↶` for a spin-back.
- Classic `export.pdb`-only sticks (rekordbox 6 exports without
  `exportLibrary.db`) still work in LIVE mode through the players, but the
  simulator cannot list their tracks until they are re-exported by rekordbox 7.

## Show behaviour

The show is a section-aware composition, not a beat flasher. A track's genre,
lighting bank/mood, BPM, key and identity choose a base look plus four related
palettes (`base`, `peak`, `cool`, `warm`). The base look is a bias, not a
track-long lock: each phrase gets its own pattern programme.

- **Intro** — Bloom → Scan → Rise as it progresses.
- **Up** — Helix → Rise → Storm. The Rise family visibly climbs; any Fill
  snaps through Storm → Rain → Shutter → Prism every 4 beats.
- **Chorus/drop** — opens on Storm, then rotates Storm → Rain → Shutter → Prism
  → Wave → Groove every 8 beats. The drop always opens on the peak pattern.
- **Down** — Ripple → Scan → Bloom while the palette cools.
- **Bridge** — Helix → Wave → Prism → Scan → Rise → Rain every 8 beats on the
  warm palette.
- **Verse** — Groove → Wave → Shutter → Helix; high-energy verses jump to
  Storm/Shutter.
- **Outro** — Bloom → Scan → Rise and cools/fades.

The palette also switches by section: Intro/Down/Outro use the cool variant,
Up blends base→peak, Chorus uses the peak variant, Bridge uses warm, Verses
use base (and escalate to peak at high energy). This is four real palettes
derived from the track/theme, not one palette with a small hue shift. The
current pattern and base look are both exposed in the frame and UI.

For tracks without rekordbox phrase data, the engine uses the analyzed live
low/mid/high band energy: quiet passages drop to Bloom/Ripple + the cool
palette, mid passages use Groove/Helix/Ripple, and loud/peak passages use
Storm/Prism/Groove + the peak palette, rotating every 8 beats. No audio
listening is involved; this is the `.2EX` analysis sampled at the playhead.

The 3-band PWV7 analysis is kept at ~50 Hz (`spectrumHd`) and sampled at the
playhead. Local playhead-window rises detect real low/mid/high onsets: low
onsets produce core kick impacts, mid onsets travel as vertical wave motion,
and high onsets add outer sparkle/shutter hits. Strong transients set the
extControl transition to 0 for a crisp hit. The engine falls back to PWV5
heights or section energy on older exports without `.2EX` files. Every look
also gets a subtle Y-axis sweep overlay, so even radial patterns have vertical
motion.

Drops happen on entering Chorus (including cue jumps), not on every phrase
boundary; Up sections are build-ups. A cue sets a persistent 7-beat accent and
initial attack. Pattern maths use controller-local geometry plus a
per-controller phase/hue offset, so each setup shows a full coherent version of
the look while the three controllers remain distinct in phase/hue.

Manual theme selection overrides the per-track palette. Brightness, energy and
motion settings are global; Punch adds a small accent on downbeats/cues/drops.
Use **BLACKOUT** immediately to kill output; **STOP STREAM** restores each
controller's previous native effect.

Reasonable defaults: brightness 82%, energy/contrast 70%, motion 1.0×, Punch on.
Use **BLACKOUT** immediately to kill output; **STOP STREAM** restores the
Nanoleaf's prior native effect.

## Run from source

Requires Node.js 22+ and a mounted rekordbox USB export.

```bash
cd prolink-lights
npm install
npm start
# open http://127.0.0.1:4780
```

Useful environment variables:

- `PORT` (default 4780)
- `HOST` (default 127.0.0.1 — dashboard only on localhost)
- `PROLINK_LIGHTS_DATA` — config directory
- `OPEN_BROWSER=1` — open the dashboard in the default browser

If `npm install` reports `better-sqlite3-multiple-ciphers` native build
problems, install Xcode command-line tools and remove `node_modules` and
`package-lock.json` before reinstalling. The packaged app already contains a
working native build.

## Run on a Raspberry Pi

The same server and dashboard run on a Raspberry Pi 4/5 (aarch64) with no Mac
involved. The Pi joins PRO DJ Link on its wired interface, controls Nanoleaf
and Govee, and serves the dashboard over the LAN.

```bash
# one-time: make sure this Mac can SSH to the Pi
ssh-copy-id -i ~/.ssh/id_rsa.pub pi

# install/update the app, Node 24, service and desktop launcher
PI_START=0 bash scripts/install-pi.sh

# after copying the config and stopping the Mac app:
ssh pi 'sudo systemctl start prolink-lights'
```

Open `http://thedjlab.local:4780/` (or `http://192.168.100.146:4780/`). The
installer places the app in `~/prolink-lights`, installs Node 24 under
`/opt/prolink-lights/runtime`, and creates the `prolink-lights` systemd
service. The service listens on `0.0.0.0:4780`; `journalctl -u prolink-lights
-f` follows its log. A **Prolink Lights** launcher (same dashboard in a
chromium `--app` window, no browser tabs or address bar) is added to the Pi
desktop, application menu, and graphical login autostart.

The Pi config is `<pi-user>/.config/prolink-lights/config.json` (mode 600) and
is not overwritten by the installer. Set `prolink.interface` to the Pi's
CDJ-facing interface — on this Pi that is `eth0`; `wlan0` is its main-network
uplink. Copy only the `nanoleaf`, `show`, `govee`, and media settings you want
from the Mac; the Nanoleaf tokens and Govee API key work on the Pi too. Stop
the Mac app before starting the Pi service: two virtual CDJs with the same ID
and two extControl streams will fight over the lights.

Linux removable media is scanned under `/media`, `/run/media` and `/mnt`, so
the simulator's USB library picker works with a rekordbox stick mounted there.
The live mode does not need a mounted stick; it still reads analysis from the
CDJ's own NFS export.

## Rebuild the macOS app

```bash
./scripts/build-app.sh
# opens dist/Prolink Lights.app
```

The app bundle contains its own macOS arm64 Node runtime, so the target Mac
doesn't need Node installed. It is ad-hoc signed for local use. For
distribution to another Mac, sign with a Developer ID and notarize it
(`codesign --deep --force --options runtime --sign "Developer ID Application: …"`
then `notarytool submit`).

## Project layout

```
server.js                  local HTTP + WebSocket server, API, 20/30 Hz light loop + 10 Hz UI state
src/anlz.js                ANLZ parser: PQTZ/PQT2 beat grid, PCO2/PCOB cues,
                           masked PSSI phrases, PWV5 waveform
src/library.js             OneLibrary database + local USB analysis loader
src/prolink.js             virtual CDJ, status/position intake, metadata + raw EXT
src/govee.js               Govee LAN output, discovery and continuous effect shapes
src/goveeZones.js          H610A segment codec and legacy smooth zone renderer
src/goveeTubeFx.js         Professional tube FX bank for H610A zones
src/showEngine.js          decks, cue/spin/drop detection, themes, light frames
src/layout.js              normalised Nanoleaf / demo panel geometry
src/nanoleaf.js            discovery, pairing, HTTP API, extControl UDP frames
src/nanoleafCluster.js     multi-controller aggregation, layout and frame split
src/libraryWorker.js       isolated USB/SQLCipher/ANLZ I/O (worker thread)
src/libraryClient.js       async main-thread interface to the library worker
src/simulator.js           analysis-driven rehearsal playback
public/                    dashboard (no framework/build step)
macapp/main.swift          WKWebView shell + embedded server lifecycle
scripts/build-app.sh       macOS bundle + ad-hoc sign
scripts/install-pi.sh      Raspberry Pi/Linux Node runtime + service + launcher
tests/                     parser, show engine, spin/cue/drop, frame encoding
```

## Verification done in this workspace

- Parsed the mounted T7 rekordbox 7 USB export: **2,597 tracks**, opening the
  SQLCipher OneLibrary database and reading real ANLZ files. Verified beat
  grids, masked PSSI phrase data (intro/up/chorus/down), PCO2 decoding and PWV5
  waveforms. The T7 export happens to contain no saved hot cues; demo cues are
  generated in the simulator for rehearsal only.
- Ran the full simulator path through the browser: load a real T7 track, play,
  jump to a phrase, trigger a demo hot cue, loop, spin-back, drop; verified
  cue-pad flash, spin badge, phrase/drop events and 20 Hz light output (30 Hz during loops).
- Verified all three controllers live simultaneously: **192.168.100.188**
  (33), **192.168.100.132** (24) and **192.168.100.191** (19) — **76 light
  panels**, each receiving the correct per-controller frame. The preview shows
  the actual triangle/hex shape layout. extControl v2 uses the documented
  2-byte count + 8 bytes/panel layout, tested explicitly.
- Added and verified high-resolution analysis: PWV7 bands kept at ~50 Hz
  (`spectrumHd`), local onset detection for low/mid/high transients, and five
  vertical movement look families (`scan`, `rise`, `rain`, `wave`, `shutter`)
  using each controller's local X/Y. Tests confirm they vary by local Y, that
  low- vs high-band onsets produce different frames, and that transitions snap
  for strong analysis hits.
- Verified the live library path produces per-position low/mid/high PWV7
  spectrum (900-point arrays) and the simulator selects per-track looks
  (e.g. `ripple`/`storm`) and section frames.
- Found and fixed the root cause of "only some lights respond": extControl
  entries were 9 bytes instead of 8 after the first panel. The old test had
  encoded the bug; it now asserts the correct 8-byte stride.
- Exercised the virtual CDJ on the LAN; the app discovered devices advertising
  themselves as `CDJ-1500X` / `DJM-V5`. Those particular devices reported
  `trackId = 0` with no media database, so a complete real-hardware validation
  of the metadata/NFS path, and of real Nanoleaf timing, still needs the actual
  CDJs and light panels.
- Verified Govee LAN control on `sticks` at 10.0.0.238: the app turned the
  fixture on with animated palette colours and off when no live picture was
  present; a cloud-assisted scan found `sticks` as the only LAN-addressable
  fixture among ten Govee cloud lights. The other nine need LAN Control enabled
  (or must be routed to the Mac) before they can join at show speed.
- `npm test` (73 tests, with two hardware-fixture skips) covers the ANLZ/PWV7 parser, 50 Hz spectrumHd, waveform-detail transport, dual-deck blending, L2 strobes, onsets, vertical looks, manual VJ flow, backspin/loop strobes, Govee H610A tube FX and segment-frame encoding, NL22 v1 + v2 frame encoding, phrase
  and mid-section pattern rotation, fill/build-up escalation, multiple section
  palettes, cue/drop/loop/spin state, beat fallback, multi-controller layout and
  frame splitting, and the protocol-correct 8-byte extControl frame.
- Reproduced and fixed the Reconnect crash: the link library's announce timer
  was still running after its UDP socket had been closed
  (`ERR_SOCKET_DGRAM_NOT_RUNNING`). The app now calls `disconnect()` before
  `close()`, ignores only that specific stale-timer error, and the Swift shell
  auto-restarts the Node server if it ever exits unexpectedly. Repeated
  Reconnect clicks and a forced child-process kill were both tested.

## Govee details

Govee lights use the unauthenticated Govee LAN API:

- discovery: UDP 4001, replies on 4002
- commands: UDP 4003 at `{"msg":{"cmd":"colorwc", ...}}`

Govee fixtures are throttled to about 10 updates per second in the app (their
LAN interface is much slower than Nanoleaf extControl). The app shortens the
loop strobes on the wall, but Govee cannot show a true 1/8-beat flash with that
update ceiling; that limit is at the fixtures, not the show engine.

### Govee H610A multizone

The H610A Glide Lively units have 12 addressable segments. Their undocumented
LAN command family (`ptReal`, a 20-byte `33 05 15 01` frame plus a 7-byte
segment bitmask and XOR checksum) is the same family used by the H6088/H61E0
strips. The frame layout and the H610A's 12-zone capability were verified by
[govee-local-api](https://github.com/Galorhallen/govee-local-api), and
[govee-lan-bridge](https://github.com/JinjAdmin/govee-lan-bridge) documents
the family's batching and pacing. Prolink Lights implements that LAN codec
directly in `src/goveeZones.js`; it does not need a cloud call, MQTT broker or
Docker sidecar. Govee2MQTT's segment path uses Govee's cloud API, which is not
fast enough for a live show, so it is not used here.

A configured H610A is inferred as 12 zones and `zoneMode: "auto"`, with the
new `tubeFx: "auto"` selector. Add `"tubeFx": "<name>"`, `"tubeFx": "look"`,
`"segments": 12`, `"zoneMode": "fixed"` or `"zoneMode": "off"` to a device
entry in `govee.devices` to change that. The `auto` selector walks the
section's FX bank (Intro/Verse/Up/Chorus/Down/Bridge/Outro/Track) as bars
advance, and the second fixture is offset in the bank so the two walls play
complementary effects. A track therefore exposes the whole 27-effect library
instead of one slow sweep. `look` maps the current Nanoleaf look to a tube FX;
`fixed` maps the legacy effect-role names (`pulse`→PULSE, `chase`→CHASE,
`spark`→PAPARAZZI, and so on); `off` keeps the documented whole-light
behaviour. Segment frames are sent at 150 ms (about 6.7 Hz) and always contain
the latest show frame; the documented whole-light commands remain at the
normal ~10 Hz.

The tube bank is in `src/goveeTubeFx.js`:

`pulse`, `chase`, `double-run`, `flag-run`, `chaser`, `moving-chaser`,
`strobe-chaser`, `spiral`, `wipe`, `fire`, `rainbow`, `lightning`, `police`,
`paparazzi`, `firework`, `explosion`, `welding`, `tv`, `bad-bulb`, `disco`,
`candle`, `marching`, `driving`, `rain`, `multi-color`, `static`, `gradient`.

The names and pattern behaviour are modelled on the standalone effect lists of
the [Astera FP1 Titan Tube manual](https://astera-led.com/wp-content/uploads/FP1_TitanTube_Technical_Reference_Manual_V1.pdf)
(16 pixel Flow-Sets; one/two/three/four-colour static and fade, simple/double/
flag running, spiral, rainbow, fire, static and moving chasers, moving strobe
and 0% softness hard colour changes) and the
[Nanlite PavoTube II 60XR](https://nanliteus.com/products/pavotube-ii-60xr-8-rgbww-led-pixel-tube-with-built-in-crmx-4-light-kit)
list (Storm, Police Car, TV, Paparazzi, Candle/Fire, Disco, Bad Bulb, Firework,
Explosion, Welding; pixel effects Hue Loop, CCT Loop, INT Loop, Multi-color,
Gradient, Scrolling, Marching, Flame, Rainbow and Driving). Prolink’s versions
are audio-driven: low/mid/high bands and their onsets set the equaliser split,
storm/paparazzi/flame activity and colour hits; amplitude widens running heads
and adds sparks; beat phases gate chasers and strobes; phrase section and bar
pick the FX bank; drops produce a hard all-white hit.

Hard-edged effects use discrete palette colours (or a fixed pro colour) rather
than interpolated palette blends. `pulse`, `fire`, `lightning` and a few others
still have stepped intensity levels because that is what their pro counterpart
does. Effects such as `rainbow`, `police`, `welding`, `candle` and the red/blue
elements intentionally use their own colour family rather than the Nanoleaf
palette.

To pick an effect at runtime, POST `{"ip":"192.168.100.160","tubeFx":"police"}` to
`/api/govee/fx` (accepts a named FX, `look`, or `auto`). The Brick UI shows the
current FX name on each Govee row with `AUTO`/`FIXED` beneath it.


Each configured light has its own effect role. The names are used as hints:
`tower` → pulse, `sticks` → chase, `right` → wave, `back` → sweep, `party` →
spark, `glide` → drift, `cube`/`sconce` → shimmer, `tv` → ambient. Other names
cycle through the same effect set. All effects interpolate through the current
mixed palette and brightness, so a full fader mix produces a shifting colour
wash rather than a binary beat flash. A backspin uses the fixed multicolour
strobe colours and a loop uses that loop length's dedicated colour; both are
temporary performance overrides.

Because Govee's LAN API uses multicast discovery, devices behind a second
router cannot be found by broadcast. **FIND VIA CLOUD** uses a Govee cloud API
key only to observe the account and restore state while probes map each LAN
enabled fixture's IP. The IP mapping is stored in the local config. The key,
like the Nanoleaf tokens, is stored only in
`~/Library/Application Support/Prolink Lights/config.json` with mode 600. LAN
Control must be switched on per device in the Govee Home app before a fixture
can answer local probes or accept show-speed commands.

## Network topology and Nanoleaf discovery

At the time of this build the main LAN is `10.0.0.0/24` (Rogers gateway
`10.0.0.1`) and a TP-Link router's WAN interface is `10.0.0.75`. That router
is a separate network: a router plugged into another router's LAN port does
not create a bridge. Broadcast discovery from the main LAN cannot see devices
behind its NAT, and there is no route back to them. The app's FIND/scan can
only see `16021/tcp` on subnets that the Mac has a direct interface for. This
is a network topology constraint, not a discovery timeout. Use AP/bridge mode,
a second Mac interface (the app now has a DJ Link interface selector), or port
forwarding as described above. The Mac's current second-interface probes did
not find an active LAN connection to the TP-Link.

## Known limits / next probes

- Real CDJ/SD/USB track lookup is built on
  [`alphatheta-connect`](https://github.com/chrisle/alphatheta-connect), which
  implements the link, remote database and NFS/OneLibrary transports; the
  app adds its own raw `.EXT` parser for phrases/cues. Hardware sign-off on
  the user's exact CDJ models is the main remaining verification.
- Rekordbox Link Export/streaming libraries are not a local ANLZ source; use
  the USB export or run the light app on a second Mac.
- Nanoleaf `extControl` has no per-frame acknowledgement. If a controller is
  being slow to accept the mode, the app reports API errors in Connections;
  the UDP path itself is fire-and-forget.
- If the Mac sleeps, UDP output and the virtual CDJ stop. Keep the Mac awake
  for a live set.


### Performance strobes

- A sustained backspin triggers a fast multicolour strobe; the 30 Hz light loop sends it while the spin is active.
- Slip/active loops strobe with a dedicated colour per loop value: 1/16, 1/8, 1/4, 1/3, 1/2, 3/4, 1, 2, 4, 8 and 16 beats. The loop length is inferred from playhead wraps; each loop pass triggers one flash, resynced at every wrap. The rate follows the loop length (capped at 15 Hz; light output runs at 30 Hz during loops).
