#!/usr/bin/env node
'use strict';

// Brick Pro ambient RGB LEDs.
//
// The six LED zones live behind the TrimUI animation driver in
// /sys/class/led_anim.  This companion follows the local Prolink Lights engine
// over HTTP, paints the current show palette onto the zones, and pulses them
// on the CDJ beat.  It is deliberately separate from the Nanoleaf/Govee engine
// so the display UI cannot stall LED output, and so it can be started during a
// running show without restarting the engine.
//
// It also performs Nanoleaf auto-discovery / pairing on the idle local
// network so a newly discovered controller can be added without manual IP
// entry (the controller still needs its physical pairing button held).
//
// On exit (or when the local engine disappears) the captured Spruce settings
// are written back, leaving the menu's own LED settings untouched.

const fs = require('fs');
const path = require('path');
const http = require('http');

const DEFAULT_LED_DIR = '/sys/class/led_anim';
const ZONE_NAMES = ['m', 'l', 'r', 'f1', 'f2', 'rear'];
// m = rear top ambient bar, l/r = joystick rings, f1/f2 = Fn indicators,
// rear = shoulder keys.  Palette index per zone keeps the paired zones
// symmetric while showing four colours from the live look palette.
const ZONE_PALETTE = { m: 0, l: 1, r: 2, f1: 1, f2: 2, rear: 3 };

// Mirror of THEMES in brick/app/ui.py.  Used when no deck is active so a
// theme change is reflected by the Brick LEDs even before a track is loaded.
const THEMES = {
  auto: ['#35f5d0', '#9b5de5', '#ff4d8d', '#ffb703'],
  aurora: ['#00f5d4', '#00bbf9', '#9b5de5', '#f15bb5'],
  solar: ['#ffb703', '#fb8500', '#ff4d6d', '#8338ec'],
  glacier: ['#e0fbfc', '#98c1d9', '#3d5a80', '#00b4d8'],
  ultraviolet: ['#7b2cbf', '#c77dff', '#ff4d6d', '#3a0ca3'],
  ember: ['#ff6d00', '#ff9500', '#ff3d00', '#6a040f'],
  prism: ['#00f5d4', '#fee440', '#ff006e', '#8338ec', '#3a86ff'],
  acid: ['#adff00', '#00ffc8', '#00e5ff', '#ff00e5'],
  noir: ['#f8f9fa', '#adb5bd', '#495057', '#dee2e6'],
};

const POLL_MS = 200;
const TICK_MS = 30;
const ENGINE_LOST_MS = 800;
const STARTUP_WAIT_MS = 15000;
const POLL_TIMEOUT_MS = 1500;

// Automatic device discovery.  Govee's multicast scan cannot cross the
// router between the Brick (192.168.100.0/24) and the Govee LAN fixtures
// (10.0.0.0/24).  Its cloud API can report each fixture's current colour, so
// a short colour-probe pass identifies the LAN address.  That pass visibly
// recolours the Govee fixtures, so it only runs after the show has been idle.
const AUTO_IDLE_MS = 5000;
const NANOLEAF_DISCOVERY_MS = 30 * 1000;
const NANOLEAF_FULL_DISCOVERY_MS = 10 * 60 * 1000;
const NANOLEAF_PAIR_RETRY_MS = 5000;

function autoDiscoveryIdle(snapshot) {
  if (!snapshot) return false;
  const active = snapshot.frame?.active || null;
  if (active && active.isPlaying) return false;
  if (snapshot.frame?.strobe) return false;
  if (snapshot.whiteout) return false;
  if (snapshot.settings?.blackout) return false;
  return true;
}

function unknownNanoleaf(found, controllers) {
  const known = new Set((controllers || []).map((c) => String(c.ip || '')));
  return (found || []).filter((item) => item && item.ip && !known.has(String(item.ip)));
}

function clampByte(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, n));
}

function parseColor(value) {
  if (Array.isArray(value) && value.length >= 3) {
    return [clampByte(value[0]), clampByte(value[1]), clampByte(value[2])];
  }
  if (typeof value !== 'string') return null;
  let s = value.trim();
  if (s.startsWith('#')) s = s.slice(1);
  if (s.length === 3) s = s.split('').map((ch) => ch + ch).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

function rgbToHex(rgb) {
  return rgb.map((v) => clampByte(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function themePalette(theme) {
  const list = THEMES[String(theme || 'auto').toLowerCase()] || THEMES.auto;
  return list.map(parseColor);
}

function paletteForSnapshot(snapshot) {
  const active = snapshot?.frame?.active || null;
  if (active && Array.isArray(active.palette)) {
    const colors = active.palette.map(parseColor).filter(Boolean);
    if (colors.length) return colors;
  }
  const manual = snapshot?.frame?.manual || null;
  if (manual?.active && Array.isArray(manual.palette)) {
    const colors = manual.palette.map(parseColor).filter(Boolean);
    if (colors.length) return colors;
  }
  return themePalette(snapshot?.settings?.theme);
}

function samplePalette(palette, phase) {
  if (!palette || !palette.length) return [255, 255, 255];
  const p = ((Number(phase) || 0) % 1 + 1) % 1;
  const position = p * palette.length;
  const i = Math.floor(position) % palette.length;
  const j = (i + 1) % palette.length;
  const a = palette[i];
  const b = palette[j];
  const k = position - Math.floor(position);
  return [0, 1, 2].map((ch) => clampByte(a[ch] + (b[ch] - a[ch]) * k));
}

function beatPhase(snapshot, nowMs) {
  const active = snapshot?.frame?.active || null;
  if (!active || !active.isPlaying) return null;
  const bpm = Number(active.bpm);
  const recorded = Number(active.beatPhase);
  if (!(bpm > 0) || !Number.isFinite(recorded)) return null;
  // frame.at is the engine tick timestamp.  Use it (rather than the HTTP
  // receive time) so the pulse stays aligned even when polling is delayed.
  const frameAt = Number(snapshot?.frame?.at);
  const ageMs = Number.isFinite(frameAt) && frameAt > 0
    ? Math.max(0, Math.min(2000, nowMs - frameAt))
    : 0;
  const t = recorded + (ageMs / 1000) * (bpm / 60);
  return { phase: ((t % 1) + 1) % 1, bpm };
}

function intensityFor(snapshot, nowMs) {
  const manual = snapshot?.frame?.manual || null;
  if (manual?.active) {
    const speed = Math.max(0, Math.min(1, Number(manual.speed) || 0));
    const energy = Math.max(0, Math.min(1, Number(manual.energy) || 0));
    const phase = Number(manual.phase) || 0;
    const wave = 0.5 + 0.5 * Math.sin(phase * Math.PI * 4);
    return {
      intensity: Math.max(0.22, Math.min(1, 0.55 + 0.3 * speed + 0.15 * energy * wave)),
      phase,
      bpm: null,
      flashing: false,
      manual: true,
    };
  }
  const active = snapshot?.frame?.active || null;
  if (active && active.isPlaying) {
    const beat = beatPhase(snapshot, nowMs);
    if (beat) {
      const peak = Number(active.beatInBar) === 1 ? 1 : 0.88;
      const floor = 0.18;
      return {
        intensity: floor + (peak - floor) * Math.exp(-beat.phase * 7),
        phase: beat.phase, bpm: beat.bpm, flashing: true,
      };
    }
    return { intensity: 0.42, phase: null, bpm: null, flashing: false };
  }
  return { intensity: active ? 0.42 : 0.32, phase: null, bpm: null, flashing: false };
}

function scaleColor(color, intensity) {
  if (intensity >= 0.999) return color.slice();
  // Quantising keeps sysfs traffic low while preserving a smooth pulse.
  return color.map((v) => Math.max(0, Math.min(255, Math.round((v * intensity) / 8) * 8)));
}

function buildLedFrame(snapshot, nowMs = Date.now()) {
  const settings = snapshot?.settings || {};
  const whiteout = Boolean(snapshot?.whiteout);
  const blackout = Boolean(settings.blackout);
  const strobe = Boolean(snapshot?.frame?.strobe);
  const palette = paletteForSnapshot(snapshot);
  const strobeColor = (Math.floor(nowMs / 33) % 2) ? [255, 0, 0] : [0, 0, 255];
  let mode = 'steady';
  let intensity = 1;
  let phase = null;
  let bpm = null;
  let flashing = false;

  if (blackout) {
    mode = 'black';
    intensity = 0;
  } else if (strobe) {
    mode = 'strobe';
    intensity = 1;
  } else if (whiteout) {
    mode = 'white';
  } else {
    const pulse = intensityFor(snapshot, nowMs);
    mode = pulse.manual ? 'manual' : (pulse.flashing ? 'bpm' : 'steady');
    intensity = pulse.intensity;
    phase = pulse.phase;
    bpm = pulse.bpm;
    flashing = pulse.flashing;
  }

  const zones = {};
  const manual = snapshot?.frame?.manual || {};
  for (let zi = 0; zi < ZONE_NAMES.length; zi++) {
    const zone = ZONE_NAMES[zi];
    if (mode === 'black') {
      zones[zone] = '000000';
    } else if (mode === 'strobe') {
      zones[zone] = rgbToHex(strobeColor);
    } else if (mode === 'white') {
      zones[zone] = 'FFFFFF';
    } else if (mode === 'manual') {
      const flow = (Number(manual.phase) || 0)
        + (Number(manual.x) || 0) * 0.12
        + (Number(manual.y) || 0) * 0.12
        + zi * 0.16;
      const base = samplePalette(palette, flow);
      zones[zone] = rgbToHex(scaleColor(base, intensity));
    } else {
      const base = palette[ZONE_PALETTE[zone] % palette.length] || palette[0] || [255, 255, 255];
      zones[zone] = rgbToHex(scaleColor(base, intensity));
    }
  }
  return { zones, mode, intensity, phase, bpm, flashing, whiteout, blackout, strobe };
}

class LedOutput {
  constructor(dir = DEFAULT_LED_DIR, options = {}) {
    this.dir = dir;
    this.log = options.log || (() => {});
    this.last = new Map();
    this.saved = new Map();
    this.opened = false;
    this.zones = ZONE_NAMES.filter((zone) => (
      fs.existsSync(this.file(`effect_rgb_hex_${zone}`)) && fs.existsSync(this.file(`effect_${zone}`))
    ));
    this.available = this.zones.length === ZONE_NAMES.length && fs.existsSync(this.file('effect_enable'));
  }

  file(name) {
    return path.join(this.dir, name);
  }

  capture() {
    this.saved.clear();
    const names = ['enable', 'effect_enable'];
    for (const zone of this.zones) {
      names.push(
        `effect_rgb_hex_${zone}`, `effect_${zone}`,
        `effect_duration_${zone}`, `effect_cycles_${zone}`,
      );
    }
    for (const name of names) {
      const target = this.file(name);
      if (!fs.existsSync(target)) continue;
      try {
        this.saved.set(name, fs.readFileSync(target, 'utf8'));
      } catch (err) {
        this.log(`could not capture ${name}: ${err.message}`);
      }
    }
  }

  writeIfExists(name, value) {
    const target = this.file(name);
    if (!fs.existsSync(target)) return;
    try {
      fs.writeFileSync(target, String(value));
    } catch (err) {
      this.log(`could not write ${name}: ${err.message}`);
    }
  }

  open() {
    if (!this.available) return false;
    this.capture();
    this.writeIfExists('enable', '1');
    this.writeIfExists('effect_enable', '1');
    for (const zone of this.zones) {
      this.writeIfExists(`effect_cycles_${zone}`, '-1');
      this.writeIfExists(`effect_duration_${zone}`, '1000');
    }
    this.opened = true;
    this.last.clear();
    return true;
  }

  apply(zones) {
    if (!this.opened) return;
    for (const zone of this.zones) {
      const hex = String(zones?.[zone] || '000000').toUpperCase();
      if (this.last.get(zone) === hex) continue;
      const colorFile = this.file(`effect_rgb_hex_${zone}`);
      const effectFile = this.file(`effect_${zone}`);
      try {
        fs.writeFileSync(colorFile, hex);
        // Writing the effect restarts the static effect with the new colour;
        // the TrimUI driver does not reliably repaint on a colour write alone.
        fs.writeFileSync(effectFile, '4');
        this.last.set(zone, hex);
      } catch (err) {
        this.log(`could not update ${zone}: ${err.message}`);
      }
    }
  }

  restore() {
    if (!this.opened) return;
    this.opened = false;
    for (const [name, value] of this.saved) {
      const target = this.file(name);
      try {
        fs.writeFileSync(target, value);
      } catch (err) {
        this.log(`could not restore ${name}: ${err.message}`);
      }
    }
    this.last.clear();
  }
}

function httpJson(url, options = {}) {
  const { method = 'GET', body = null, timeoutMs = POLL_TIMEOUT_MS } = options;
  const payload = body === null || body === undefined
    ? null
    : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch (err) { reject(err); return; }
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port || 80,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        let data = null;
        const text = Buffer.concat(chunks).toString('utf8');
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function getJson(url) {
  const res = await httpJson(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.data;
}

function postJson(url, body = null, timeoutMs = POLL_TIMEOUT_MS) {
  return httpJson(url, { method: 'POST', body, timeoutMs });
}

async function main() {
  const dir = process.env.PROLINK_LIGHTS_LED_DIR || DEFAULT_LED_DIR;
  const host = process.env.PROLINK_LIGHTS_HOST || '127.0.0.1';
  const port = Number(process.env.PROLINK_LIGHTS_PORT || 4780);
  const logFile = process.env.PROLINK_LIGHTS_LED_LOG || '';
  const log = (message) => {
    const line = `[leds] ${new Date().toISOString()} ${message}`;
    console.error(line);
    if (logFile) {
      try { fs.appendFileSync(logFile, line + '\n'); } catch { /* diagnostics only */ }
    }
  };
  const output = new LedOutput(dir, { log });

  if (!output.available) {
    log('TrimUI led_anim interface not found; Brick LEDs left alone.');
    return;
  }
  output.open();
  log(`following show on ${host}:${port}`);

  const startTime = Date.now();
  let snapshot = null;
  let lastGood = 0;
  let stopped = false;
  let tickTimer = null;
  const discovery = {
    idleSince: 0,
    lastNanoleafScan: 0,
    lastFullNanoleafScan: 0,
    nanoleafScanBusy: false,
    nanoleafCandidates: new Map(),
    nanoleafPairAttempts: new Map(),
    nanoleafPairBusy: new Set(),
  };

  function stop(reason) {
    if (stopped) return;
    stopped = true;
    if (tickTimer) clearInterval(tickTimer);
    output.restore();
    log(`stopped: ${reason}`);
    process.exit(0);
  }

  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGHUP', () => stop('SIGHUP'));
  process.on('uncaughtException', (err) => {
    log(`error: ${err.message}`);
    stop('uncaught error');
  });

  function enginePath(pathname) {
    return `http://${host}:${port}${pathname}`;
  }

  function idleNow() {
    return autoDiscoveryIdle(snapshot);
  }

  function maybePairNanoleaf(ip, name, now = Date.now()) {
    if (!idleNow()) return;
    const key = String(ip || '');
    if (!key || discovery.nanoleafPairBusy.has(key)) return;
    const known = new Set((snapshot?.nanoleaf?.controllers || []).map((c) => String(c.ip || '')));
    if (known.has(key)) {
      discovery.nanoleafCandidates.delete(key);
      return;
    }
    if (now - (discovery.nanoleafPairAttempts.get(key) || 0) < NANOLEAF_PAIR_RETRY_MS) return;
    discovery.nanoleafPairAttempts.set(key, now);
    discovery.nanoleafPairBusy.add(key);
    httpJson(`http://${key}:16021/api/v1/new`, { method: 'POST', timeoutMs: 1500 })
      .then(async (res) => {
        if (!res.ok || !res.data?.auth_token) return;
        const stillKnown = new Set((snapshot?.nanoleaf?.controllers || []).map((c) => String(c.ip || '')));
        if (stillKnown.has(key)) {
          discovery.nanoleafCandidates.delete(key);
          return;
        }
        log(`Nanoleaf ${key} is in pairing mode; adding it`);
        const connected = await postJson(enginePath('/api/nanoleaf/connect'), {
          ip: key, token: res.data.auth_token, name: name || '',
        }, 30000);
        if (connected.ok && connected.data?.ok !== false) {
          discovery.nanoleafCandidates.delete(key);
          log(`Nanoleaf ${key} paired and added`);
        } else {
          log(`Nanoleaf ${key} paired but could not be connected (HTTP ${connected.status})`);
        }
      })
      .catch(() => {})
      .finally(() => { discovery.nanoleafPairBusy.delete(key); });
  }

  function retryNanoleafPairing(now) {
    for (const [ip, name] of discovery.nanoleafCandidates) {
      maybePairNanoleaf(ip, name, now);
    }
  }

  function discoverNanoleaf(now) {
    if (discovery.nanoleafScanBusy) return;
    if (now - discovery.lastNanoleafScan < NANOLEAF_DISCOVERY_MS) return;
    discovery.lastNanoleafScan = now;
    const full = !discovery.lastFullNanoleafScan
      || now - discovery.lastFullNanoleafScan >= NANOLEAF_FULL_DISCOVERY_MS;
    if (full) discovery.lastFullNanoleafScan = now;
    discovery.nanoleafScanBusy = true;
    postJson(enginePath('/api/nanoleaf/discover'), { timeoutMs: 1600, scan: full }, 12000)
      .then((res) => {
        if (!res.ok) return;
        const found = Array.isArray(res.data?.found) ? res.data.found : [];
        const controllers = snapshot?.nanoleaf?.controllers || [];
        const known = new Set(controllers.map((c) => String(c.ip || '')));
        for (const ip of [...discovery.nanoleafCandidates.keys()]) {
          if (known.has(ip)) discovery.nanoleafCandidates.delete(ip);
        }
        for (const item of unknownNanoleaf(found, controllers)) {
          discovery.nanoleafCandidates.set(String(item.ip), item.name || '');
        }
      })
      .catch(() => {})
      .finally(() => { discovery.nanoleafScanBusy = false; });
  }

  function maybeAutoDiscover(now) {
    if (!idleNow()) {
      discovery.idleSince = 0;
      return;
    }
    if (!discovery.idleSince) discovery.idleSince = now;
    if (now - discovery.idleSince < AUTO_IDLE_MS) return;
    discoverNanoleaf(now);
    retryNanoleafPairing(now);
  }

  tickTimer = setInterval(() => {
    if (stopped || !snapshot) return;
    try {
      output.apply(buildLedFrame(snapshot, Date.now()).zones);
    } catch (err) {
      log(`update error: ${err.message}`);
    }
  }, TICK_MS);

  async function poll() {
    if (stopped) return;
    try {
      const next = await getJson(`http://${host}:${port}/api/bootstrap`);
      if (next && next.frame) {
        snapshot = next;
        lastGood = Date.now();
      }
    } catch {
      // engine may be shutting down; check the timers below
    }
    const now = Date.now();
    if (snapshot && now - lastGood > ENGINE_LOST_MS) {
      stop('engine stopped');
      return;
    }
    if (!snapshot && now - startTime > STARTUP_WAIT_MS) {
      stop('engine unavailable');
      return;
    }
    maybeAutoDiscover(now);
    setTimeout(poll, POLL_MS);
  }

  poll();
}

module.exports = {
  DEFAULT_LED_DIR,
  ZONE_NAMES,
  ZONE_PALETTE,
  THEMES,
  parseColor,
  rgbToHex,
  themePalette,
  paletteForSnapshot,
  beatPhase,
  intensityFor,
  buildLedFrame,
  LedOutput,
  autoDiscoveryIdle,
  unknownNanoleaf,
  samplePalette,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(`[leds] fatal: ${err.stack || err.message}`);
    process.exit(1);
  });
}
