'use strict';

// Govee LAN lighting companion.
//
// The Nanoleaf wall is the spatial, analysis-driven show.  Govee lights sit
// alongside it: single-zone fixtures get their own continuous animation
// shapes, while H610A tubes run the hard-edged professional tube FX bank
// from goveeTubeFx.js across all 12 LAN zones.  They share the current mixed
// palette, so fader changes, EQ colour bands, filter movement and the
// two-deck blend are reflected here too.
//
// Control uses Govee's local LAN API (UDP 4003).  No cloud key is required.
// A device must have "LAN Control" enabled once in the Govee Home app.  The
// old GoveeHome LAN API exposes scan on multicast 239.255.255.250:4001 and
// replies on UDP 4002; scan works on the same L2 as this Mac.

const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');
const {
  clamp, lerp, mixRgb, hexToRgb, rgbToHsl, hslToRgb, shiftHue,
} = require('./util');
const {
  ZONE_UPDATE_MS, segmentCountForDefinition, zoneModeForDefinition,
  manualZoneColors, segmentFramesForColors, ptRealData,
} = require('./goveeZones');
const {
  TUBE_FX_BY_EFFECT, TUBE_FX_BY_LOOK, normalizeTubeFx, chooseTubeFx, tubeFxColors,
} = require('./goveeTubeFx');

const SCAN_PORT = 4001;
const REPLY_PORT = 4002;
const CONTROL_PORT = 4003;
const GOVE_MULTICAST = '239.255.255.250';
const SCAN_MESSAGE = JSON.stringify({ msg: { cmd: 'scan', data: { account_topic: 'reserve' } } });
const MIN_UPDATE_MS = 90;

// Same fixed performance colours used by the Nanoleaf wall.  They are used
// only for a backspin (the speed of the strobe is the point).
const SPIN_COLORS = [
  '#ffffff', '#00f5ff', '#ff2bd6', '#ffe600', '#00ff88', '#ff7a00', '#8b5cf6', '#ff3b30',
].map(hexToRgb);

const LOOP_PULSE_HZ = {
  '1/16': 8, '1/8': 8, '1/4': 7, '1/3': 7, '1/2': 6,
  '3/4': 5, '1': 4, '2': 3, '4': 2, '8': 1.5, '16': 1,
};

const EFFECTS = ['pulse', 'chase', 'wave', 'sweep', 'spark', 'drift', 'shimmer', 'ambient'];

function isPrivateIPv4(ip) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip))) return false;
  const parts = String(ip).split('.').map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return false;
  return parts[0] === 10
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || parts[0] === 127;
}

function effectForDevice(name, index) {
  const n = String(name || '').toLowerCase();
  if (n.includes('tower')) return 'pulse';
  if (n.includes('stick')) return 'chase';
  if (n.includes('right')) return 'wave';
  if (n.includes('back')) return 'sweep';
  if (n.includes('party')) return 'spark';
  if (n.includes('glide')) return 'drift';
  if (n.includes('cube') || n.includes('sconce')) return 'shimmer';
  if (n.includes('tv')) return 'ambient';
  return EFFECTS[index % EFFECTS.length];
}

function stablePhase(value) {
  let hash = 2166136261;
  for (const ch of String(value)) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 1000) / 1000 * Math.PI * 2;
}

function smoothWave(x) {
  return 0.5 + 0.5 * Math.sin(x);
}

// Smoothly interpolate through four palette colours. A real palette gives a
// moving gradient; a dark colour stays dark.
function paletteAt(palette, phase) {
  if (!palette || !palette.length) return [255, 255, 255];
  const p = ((phase % 1) + 1) % 1;
  const last = palette.length - 1;
  const position = p * last;
  const i = Math.min(last, Math.floor(position));
  const j = Math.min(last, i + 1);
  return mixRgb(palette[i], palette[j], position - i);
}

function blendPalette(palette, i, j, k) {
  const a = palette[i % palette.length] || palette[0] || [255, 255, 255];
  const b = palette[j % palette.length] || palette[0] || [255, 255, 255];
  return mixRgb(a, b, clamp(k));
}

function framePalette(frame) {
  const a = frame?.active;
  if (Array.isArray(a?.palette) && a.palette.length) {
    return a.palette.map((c) => (Array.isArray(c) ? c.map((v) => clamp(Number(v) || 0, 0, 255)) : [255, 255, 255]));
  }
  const manual = frame?.manual;
  if (manual?.active && Array.isArray(manual.palette) && manual.palette.length) {
    return manual.palette.map((c) => (Array.isArray(c) ? c.map((v) => clamp(Number(v) || 0, 0, 255)) : [255, 255, 255]));
  }
  // Fallback for unusual frames: take a handful of even samples from the
  // rendered wall.  This is only needed for non-standard frames.
  if (Array.isArray(frame?.panels) && frame.panels.length) {
    const sample = [];
    for (let i = 0; i < 4; i++) {
      const p = frame.panels[Math.floor((i + 0.5) * frame.panels.length / 4)];
      if (p?.color) sample.push(p.color.map((v) => clamp(Number(v) || 0, 0, 255)));
    }
    if (sample.length) return sample;
  }
  return [[255, 255, 255]];
}

function effectShape(effect, ctx) {
  const { palette, energy, beatPhase, beatIndex, t, phraseProgress, section, index, spectrum, seed } = ctx;
  const phase = seed + index * 0.23;
  const beat = 1 - clamp(beatPhase);
  const beatPulse = Math.pow(beat, 2.4);
  let color;
  let level;

  switch (effect) {
    case 'pulse': {
      // A round low-end pulse with a slow palette drift; no on/off flashing.
      const drift = smoothWave(t * 0.55 + phase + phraseProgress * 2.2);
      color = blendPalette(palette, 0, 1, drift);
      color = mixRgb(color, palette[2], 0.18 * smoothWave(t * 0.32 + phase));
      level = 0.54 + 0.27 * beatPulse + 0.16 * energy + 0.05 * smoothWave(t * 0.7 + phase);
      break;
    }
    case 'chase': {
      // Beat-locked travel through the palette; smooth colour interpolation,
      // not four hard flashes.  It moves fastest in choruses and drops.
      const travel = (beatIndex * 0.5 + beatPhase * 0.35 + index * 0.19 + phraseProgress * 0.8) / 2.2;
      color = paletteAt(palette, travel);
      color = shiftHue(color, 10 * Math.sin(t * 0.6 + phase));
      level = 0.58 + 0.26 * smoothWave(beatPhase * Math.PI * 2) + 0.16 * energy;
      break;
    }
    case 'wave': {
      const k = smoothWave(t * 0.7 + phase * 1.4 + phraseProgress * 3.5);
      color = blendPalette(palette, 1, 3, k);
      color = mixRgb(color, palette[0], 0.22 * smoothWave(t * 0.4 + phase));
      level = 0.6 + 0.22 * smoothWave(t * 1.1 + phase) + 0.15 * energy;
      break;
    }
    case 'sweep': {
      const sweep = ((t * (0.07 + 0.06 * energy) + index * 0.21 + phraseProgress * 0.35) % 1);
      color = paletteAt(palette, sweep);
      color = shiftHue(color, 18 * sweep - 6);
      level = 0.55 + 0.3 * smoothWave(t * 0.75 + phase) + 0.13 * energy;
      break;
    }
    case 'spark': {
      // Fine high-frequency sparkle over a high-mid colour.
      color = blendPalette(palette, 2, 3, 0.5 + 0.5 * smoothWave(t * 0.8 + phase));
      const glint = Math.pow(0.5 + 0.5 * Math.sin(t * (4.5 + 2.5 * index) + phase * 3 + spectrum.high * 9), 5);
      color = mixRgb(color, [255, 255, 255], 0.25 + 0.35 * glint);
      level = 0.5 + 0.24 * spectrum.high + 0.25 * glint + 0.1 * energy;
      break;
    }
    case 'drift': {
      const drift = (t * 0.025 + index * 0.11 + phraseProgress * 0.2) % 1;
      color = paletteAt(palette, drift);
      color = mixRgb(color, palette[0], 0.18 * smoothWave(t * 0.27 + phase));
      level = 0.52 + 0.16 * energy + 0.12 * smoothWave(t * 0.33 + phase);
      break;
    }
    case 'shimmer': {
      color = blendPalette(palette, 1, 2, 0.5 + 0.5 * smoothWave(t * 0.5 + phase));
      const shimmer = Math.pow(0.5 + 0.5 * Math.sin(t * (7 + 2 * index) + phase + beatPhase * 3), 4);
      color = mixRgb(color, [235, 240, 255], 0.12 + 0.38 * shimmer);
      level = 0.55 + 0.18 * shimmer + 0.12 * energy;
      break;
    }
    case 'ambient':
    default: {
      // Slow wash for a TV bias light or a large wall fixture.
      color = paletteAt(palette, t * 0.018 + index * 0.13 + phraseProgress * 0.2);
      color = mixRgb(color, palette[1], 0.2 * smoothWave(t * 0.2 + phase));
      level = 0.5 + 0.13 * energy + 0.1 * smoothWave(t * 0.24 + phase);
      break;
    }
  }
  // Section character: builds gain a little energy, an outro fades gently.
  if (section === 'Up') level *= 1 + 0.07 * phraseProgress;
  else if (section === 'Outro') level *= 1 - 0.22 * phraseProgress;
  else if (section === 'Intro') level *= 0.86;
  // A drop can warm/cool the fixture without becoming a white strobe.
  if (ctx.drop) {
    color = mixRgb(color, [255, 245, 230], 0.12);
    level = Math.min(1, level + 0.12);
  }
  return {
    color: color.map((v) => clamp(Number(v) || 0, 0, 255)),
    level: clamp(level, 0.16, 1.05),
  };
}

function averageColors(colors) {
  if (!Array.isArray(colors) || !colors.length) return [0, 0, 0];
  const sum = [0, 0, 0];
  for (const c of colors) {
    if (!Array.isArray(c)) continue;
    for (let i = 0; i < 3; i += 1) sum[i] += Number(c[i]) || 0;
  }
  return sum.map((v) => Math.round(clamp(v / colors.length, 0, 255)));
}

function loopPulse(label, t, index, loopBeats) {
  const hz = LOOP_PULSE_HZ[label] || (loopBeats ? clamp(2 / loopBeats, 0.6, 8) : 4);
  const phase = ((t * hz + index * 0.37) % 1 + 1) % 1;
  // Soft-edged strobe with a 60% duty cycle.  Govee's LAN update rate is
  // ~9 Hz, so the smaller loops may alias; the colour identity is still clear.
  return phase < 0.58 ? 1 : 0.16;
}

class GoveeService extends EventEmitter {
  constructor(options = {}) {
    super();
    this.enabled = options.enabled !== false;
    this.logger = options.log || (() => {});
    this.recv = null;
    this.tx = null;
    this.scanTimer = null;
    this.zoneTimer = null;
    this.started = false;
    this.scanning = false;
    this.lastUpdate = 0;
    this.strobeStep = 0;
    this.strobeWasActive = false;
    this.lastPhraseKey = null;
    this.phraseFlashAt = 0;
    this.dropFlashAt = 0;
    this.dropWas = false;
    this.devices = new Map();
    this.discovery = { active: false, startedAt: 0, found: [], error: null };
    this.output = { live: false, mode: null, master: 0, effect: null, at: 0 };
    for (const device of options.devices || []) this.addDevice(device, { source: 'config' });
    this.scanEveryMs = Math.max(5000, Number(options.scanEveryMs || 20000));
    this.turnOffOnStart = options.turnOffOnStart !== false;
    this.discoveryEnabled = options.discovery !== false;
    this.apiKey = options.apiKey || '';
    this.localAddresses = new Set();
    try {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const iface of list || []) if (iface.family === 'IPv4' && !iface.internal) this.localAddresses.add(iface.address);
      }
    } catch { /* ignore */ }
    this.mapSubnets = Array.isArray(options.mapSubnets) ? options.mapSubnets.slice() : [];
    this.mapping = false;
    this.cloudDevices = [];
    this.cloudMap = null;
  }

  addDevice(def, options = {}) {
    if (!def || !def.ip) return null;
    const ip = String(def.ip).trim();
    if (!isPrivateIPv4(ip)) return null;
    let device = this.devices.get(ip);
    if (!device) {
      const order = this.devices.size;
      const sku = def.sku || def.model || '';
      const segments = segmentCountForDefinition({ ...def, sku, model: def.model || sku });
      device = {
        ip,
        name: String(def.name || `Govee ${def.sku || def.model || 'light'} ${ip.split('.').pop()}`),
        sku,
        model: def.model || sku,
        source: options.source || def.source || 'manual',
        effect: def.effect || effectForDevice(def.name, order),
        segments,
        zoneMode: zoneModeForDefinition(def, segments),
        tubeFx: normalizeTubeFx(def.tubeFx),
        zonePattern: null,
        zonePending: null,
        zonePendingAt: 0,
        lastZoneAt: 0,
        lastWholeAt: 0,
        lastZoneColors: null,
        seed: stablePhase(`${ip}:${def.name || ''}`),
        on: false,
        lastColor: [0, 0, 0],
        lastSentAt: 0,
        lastError: null,
        discoveredAt: options.discoveredAt || 0,
      };
      this.devices.set(ip, device);
    } else {
      if (def.name) device.name = String(def.name);
      if (def.sku) device.sku = String(def.sku);
      if (def.model) device.model = String(def.model);
      if (def.effect) device.effect = String(def.effect);
      if (def.tubeFx !== undefined) device.tubeFx = normalizeTubeFx(def.tubeFx);
      if (options.source) device.source = options.source;
      if (def.segments !== undefined) {
        const segments = segmentCountForDefinition({ ...def, sku: def.sku || device.sku, model: def.model || device.model });
        device.segments = segments;
        device.zoneMode = zoneModeForDefinition(def, segments);
      } else if (def.zoneMode !== undefined || def.zones !== undefined) {
        device.zoneMode = zoneModeForDefinition(def, device.segments || 0);
      } else if (device.segments === undefined || device.segments === null) {
        const segments = segmentCountForDefinition({ ...def, sku: def.sku || device.sku, model: def.model || device.model });
        device.segments = segments;
        device.zoneMode = zoneModeForDefinition(def, segments);
      }
    }
    return device;
  }

  removeDevice(ip) {
    const removed = this.devices.delete(String(ip));
    if (removed) this.emit('change');
    return removed;
  }

  setTubeFx(ip, value) {
    const device = this.devices.get(String(ip));
    if (!device) return null;
    device.tubeFx = normalizeTubeFx(value);
    device.zonePattern = null;
    this.emit('change');
    return device;
  }

  list() {
    const out = [];
    let index = 0;
    for (const device of this.devices.values()) {
      out.push({
        ip: device.ip, name: device.name, sku: device.sku, model: device.model,
        source: device.source, effect: device.effect, on: device.on,
        segments: device.segments || 0, zoneMode: device.zoneMode || 'off',
        tubeFx: normalizeTubeFx(device.tubeFx),
        zonePattern: device.zonePattern || null,
        lastColor: device.lastColor.slice(), lastSentAt: device.lastSentAt,
        lastError: device.lastError, index,
      });
      index += 1;
    }
    return out;
  }

  info() {
    return {
      enabled: this.enabled,
      started: this.started,
      devices: this.list(),
      discovery: { ...this.discovery, found: this.discovery.found.slice() },
      output: { ...this.output },
      error: this.discovery.error,
      cloud: {
        configured: !!this.apiKey,
        map: this.cloudMap,
        devices: this.cloudDevices.map((device) => ({
          device: device.device, name: device.deviceName, model: device.model,
          online: device.online, lan: device.lanIp || null,
        })),
      },
    };
  }

  setApiKey(apiKey) {
    this.apiKey = String(apiKey || '').trim();
    this.emit('change');
  }

  start() {
    if (this.started || !this.enabled) return this;
    this.started = true;
    try {
      this.tx = dgram.createSocket('udp4');
      this.tx.on('error', (err) => this.logger('warn', `Govee socket error: ${err.message}`));
      this.tx.bind(() => {
        // Start from a known dark state.  The show turns fixtures back on
        // whenever there is a live, non-muted picture.
        if (this.turnOffOnStart) for (const device of this.devices.values()) this._send(device.ip, { cmd: 'turn', data: { value: 0 } });
      });
    } catch (err) {
      this.logger('warn', `Govee command socket unavailable: ${err.message}`);
    }
    if (this.discoveryEnabled) this._startDiscovery();
    this.scanTimer = setInterval(() => this.scan(1800).catch(() => {}), this.scanEveryMs);
    if (this.scanTimer.unref) this.scanTimer.unref();
    this.zoneTimer = setInterval(() => this._flushZoneFrames(), ZONE_UPDATE_MS);
    if (this.zoneTimer.unref) this.zoneTimer.unref();
    return this;
  }

  stop() {
    this.started = false;
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.scanTimer = null;
    if (this.zoneTimer) clearInterval(this.zoneTimer);
    this.zoneTimer = null;
    for (const device of this.devices.values()) {
      device.zonePending = null;
      if (device.on) {
        this._send(device.ip, { cmd: 'turn', data: { value: 0 } }, true);
        device.on = false;
      }
    }
    try { this.recv?.close(); } catch { /* ignore */ }
    try { this.tx?.close(); } catch { /* ignore */ }
    this.recv = null;
    this.tx = null;
  }

  _startDiscovery() {
    try {
      this.recv = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.recv.on('message', (buf, rinfo) => this._onDiscoveryMessage(buf, rinfo));
      this.recv.on('error', (err) => this.logger('warn', `Govee discovery: ${err.message}`));
      this.recv.bind(REPLY_PORT, () => {
        try { this.recv.addMembership(GOVE_MULTICAST); } catch { /* multicast may not be available */ }
        try { this.recv.setBroadcast(true); } catch { /* ignore */ }
        this.scan(1500).catch(() => {});
      });
    } catch (err) {
      this.discovery.error = err.message;
      this.logger('warn', `Govee discovery unavailable: ${err.message}`);
    }
  }

  broadcastAddresses() {
    const addresses = new Set(['255.255.255.255']);
    try {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const iface of list || []) {
          if (iface.family !== 'IPv4' || iface.internal) continue;
          const ip = iface.address.split('.').map(Number);
          const mask = iface.netmask.split('.').map(Number);
          const bcast = ip.map((n, i) => ((n & mask[i]) | (~mask[i] & 255)));
          addresses.add(bcast.join('.'));
        }
      }
    } catch { /* ignore */ }
    return [...addresses];
  }

  scan(timeoutMs = 1800) {
    if (!this.started || this.scanning || !this.recv) return Promise.resolve(this.info());
    this.scanning = true;
    this.discovery.active = true;
    this.discovery.startedAt = Date.now();
    this.discovery.found = [];
    this.discovery.error = null;
    return new Promise((resolve) => {
      const done = () => {
        this.scanning = false;
        this.discovery.active = false;
        clearTimeout(timer);
        resolve(this.info());
      };
      const timer = setTimeout(done, Math.max(300, Number(timeoutMs) || 1800));
      try {
        const buf = Buffer.from(SCAN_MESSAGE);
        for (const host of [GOVE_MULTICAST, ...this.broadcastAddresses()]) {
          this.recv.send(buf, SCAN_PORT, host, () => {});
        }
      } catch (err) {
        this.discovery.error = err.message;
      }
    });
  }

  _onDiscoveryMessage(buf, rinfo) {
    let msg;
    try { msg = JSON.parse(buf.toString('utf8')); } catch { return; }
    if (msg?.msg?.cmd !== 'scan') return;
    const data = msg.msg.data || {};
    const ip = String(data.ip || rinfo.address || '');
    if (!isPrivateIPv4(ip)) return;
    const sku = String(data.sku || data.model || '');
    this.discovery.found.push({ ip, sku, device: data.device || null });
    let device = this.devices.get(ip);
    if (!device) {
      device = this.addDevice({ ip, name: `Govee ${sku || 'light'} ${ip.split('.').pop()}`, sku, source: 'discovery' }, { discoveredAt: Date.now() });
      if (device) {
        this.logger('info', `Govee LAN light found: ${device.name} at ${ip}.`);
        this.emit('change');
      }
    } else if (sku && device.sku !== sku) {
      device.sku = sku;
      if (!device.model) device.model = sku;
    }
  }

  _scanPrefixes() {
    const prefixes = new Set();
    for (const prefix of this.mapSubnets) {
      if (/^\d{1,3}(\.\d{1,3}){2}$/.test(String(prefix)) && isPrivateIPv4(`${prefix}.1`)) prefixes.add(String(prefix));
    }
    try {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const iface of list || []) {
          if (iface.family !== 'IPv4' || iface.internal) continue;
          if (!isPrivateIPv4(iface.address) || iface.address.startsWith('127.')) continue;
          const parts = iface.address.split('.');
          if (parts.length === 4) prefixes.add(parts.slice(0, 3).join('.'));
        }
      }
    } catch { /* ignore */ }
    for (const device of this.devices.values()) {
      const parts = String(device.ip).split('.');
      if (parts.length === 4) prefixes.add(parts.slice(0, 3).join('.'));
    }
    return [...prefixes].slice(0, 20);
  }

  async _cloudRequest(pathname) {
    if (!this.apiKey) throw new Error('Govee cloud API key not configured');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const base = 'https://developer-api.govee.com';
      const response = await fetch(base + pathname, {
        headers: { 'Govee-API-Key': this.apiKey, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Govee cloud HTTP ${response.status}`);
      const json = await response.json();
      if (json.code !== undefined && Number(json.code) !== 200) throw new Error(`Govee cloud: ${json.message || json.code}`);
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async _cloudDevices() {
    const json = await this._cloudRequest('/v1/devices');
    return json?.data?.devices || [];
  }

  async _cloudState(device) {
    const params = new URLSearchParams({ device: device.device, model: device.model });
    const json = await this._cloudRequest(`/v1/devices/state?${params.toString()}`);
    return { ...(json?.data || {}), properties: (json?.data?.properties || []).reduce((out, p) => ({ ...out, ...p }), {}) };
  }

  _sendMappedColor(ip, color) {
    return this._color(ip, color);
  }

  // Find LAN IPs for cloud-account lights.  The Govee cloud is used only to
  // name/observe the fixtures; actual addressing still uses the local UDP API.
  // It briefly assigns every address in the candidate /24s a unique colour and
  // reads the colour back from the cloud, then restores the original power and
  // colour.  This is intentionally opt-in and only runs when the show is idle.
  async mapLanLights({ timeoutMs = 3500 } = {}) {
    if (!this.apiKey) throw new Error('Govee cloud API key is not configured');
    if (this.mapping) throw new Error('A Govee cloud/LAN mapping is already running');
    this.mapping = true;
    for (const device of this.devices.values()) device.zonePending = null;
    const restore = [];
    try {
      const cloudDevices = (await this._cloudDevices()).filter((d) => (d.supportCmds || []).includes('color'));
      this.cloudDevices = cloudDevices.map((d) => ({ ...d, online: false, lanIp: null }));
      if (!cloudDevices.length) throw new Error('No Govee colour lights found in the cloud account');

      const before = new Map();
      for (const device of cloudDevices) {
        try {
          const state = await this._cloudState(device);
          before.set(device.device, state);
          const entry = this.cloudDevices.find((d) => d.device === device.device);
          if (entry) entry.online = state.online === true || state.online === 'true';
        } catch { /* rate limit or transient; continue */ }
      }

      const prefixes = this._scanPrefixes();
      if (!prefixes.length) throw new Error('No candidate LAN subnet found');
      const markers = [];
      for (let index = 0; index < prefixes.length; index++) {
        const green = 20 + index * 15;
        if (green > 245) break;
        markers.push({ prefix: prefixes[index], green });
      }
      if (!markers.length) throw new Error('Too many candidate subnets');

      // Sentinel colours are sent IP by IP, paced enough to avoid a flood of
      // 500 UDP datagrams while still completing in a couple of seconds.
      for (const marker of markers) {
        for (let octet = 1; octet <= 254; octet++) {
          // Don't disturb this Mac's own address.
          const target = `${marker.prefix}.${octet}`;
          if (this.localAddresses.has(target)) continue;
          this._sendMappedColor(target, [octet, marker.green, 0]);
          if (octet % 32 === 0) await new Promise((resolve) => setTimeout(resolve, 15));
        }
      }
      await new Promise((resolve) => setTimeout(resolve, timeoutMs));

      const found = [];
      for (const device of cloudDevices) {
        let state;
        try { state = await this._cloudState(device); } catch { continue; }
        const color = state.properties?.color;
        if (!color || state.properties?.powerState !== 'on') continue;
        const marker = markers.find((m) => color.g === m.green && color.b === 0);
        if (!marker) continue;
        const ip = `${marker.prefix}.${color.r}`;
        if (!isPrivateIPv4(ip)) continue;
        this.addDevice({
          ip,
          name: device.deviceName || device.model,
          sku: device.model,
          model: device.model,
          source: 'cloud-lan',
        });
        const entry = this.cloudDevices.find((d) => d.device === device.device);
        if (entry) entry.lanIp = ip;
        found.push({ device: device.device, name: device.deviceName, model: device.model, ip });
        const original = before.get(device.device)?.properties || {};
        restore.push({ ip, color: original.color, brightness: original.brightness, powerState: original.powerState });
      }

      // Restore every found fixture to its previous cloud-reported state.
      for (const item of restore) {
        if (item.color) this._color(item.ip, [item.color.r, item.color.g, item.color.b]);
        if (Number.isFinite(Number(item.brightness))) this._brightness(item.ip, Number(item.brightness));
        this._turn(item.ip, item.powerState === 'on');
        for (const device of this.devices.values()) {
          if (device.ip === item.ip) device.on = item.powerState === 'on';
        }
        await new Promise((resolve) => setTimeout(resolve, 130));
      }

      this.cloudMap = {
        at: Date.now(), total: cloudDevices.length, mapped: found.length,
        subnets: prefixes, found,
      };
      this.emit('change');
      return this.cloudMap;
    } finally {
      this.mapping = false;
    }
  }

  _send(ip, message, force = false) {
    if (!this.tx) return false;
    try {
      const buf = Buffer.from(JSON.stringify({ msg: message }));
      this.tx.send(buf, CONTROL_PORT, ip, (err) => {
        if (err && this.devices.has(ip)) {
          const device = this.devices.get(ip);
          device.lastError = err.message;
        }
      });
      return true;
    } catch { return false; }
  }

  _color(ip, rgb) {
    return this._send(ip, { cmd: 'colorwc', data: { color: { r: rgb[0], g: rgb[1], b: rgb[2] }, colorTemInKelvin: 0 } });
  }

  _turn(ip, on) {
    return this._send(ip, { cmd: 'turn', data: { value: on ? 1 : 0 } });
  }

  _brightness(ip, value) {
    return this._send(ip, { cmd: 'brightness', data: { value: clamp(Math.round(value), 1, 100) } });
  }

  // Zone frames are serialised separately from the ~10 Hz whole-light path.
  // Govee's segment command family wants a little more time between ptReal
  // datagrams; 150 ms is the pacing used by the LAN bridge's verified lights.
  // We always send the most recent show frame, so a slow fixture never
  // accumulates a backlog.
  _flushZoneFrames() {
    if (!this.started || !this.enabled || this.mapping || !this.tx) return;
    const now = Date.now();
    for (const device of this.devices.values()) {
      if (!device.zonePending || device.zoneMode === 'off' || !(device.segments > 0) || !device.on) {
        if (!device.on) device.zonePending = null;
        continue;
      }
      if (now - (device.lastWholeAt || 0) < ZONE_UPDATE_MS - 12) continue;
      const colors = device.zonePending;
      device.zonePending = null;
      const frames = segmentFramesForColors(colors, device.segments);
      if (!frames.length) continue;
      this._send(device.ip, { cmd: 'ptReal', data: ptRealData(frames) });
      device.lastZoneAt = now;
      device.lastZoneColors = colors;
      device.lastSentAt = now;
      device.lastColor = averageColors(colors);
    }
  }

  _wakeDevice(device, rgb) {
    // colorwc also wakes a Govee fixture; follow with a single brightness
    // command so subsequent RGB scaling is relative to 100%.
    this._turn(device.ip, true);
    this._color(device.ip, rgb);
    this._brightness(device.ip, 100);
    device.on = true;
    device.lastWholeAt = Date.now();
    device.lastColor = rgb.slice();
    device.lastSentAt = Date.now();
  }

  // Called every show frame tick.  Whole-light updates run at the documented
  // LAN rate; zone-capable fixtures queue per-segment frames for a 150 ms
  // sender so a 12-zone frame does not exceed the fixture's command rate.
  applyFrame(frame, now, settings = {}) {
    if (!this.enabled || !this.started || !this.devices.size || this.mapping) return;
    if (now - this.lastUpdate < MIN_UPDATE_MS) return;
    this.lastUpdate = now;

    const active = frame?.active || null;
    const manual = frame?.manual?.active ? frame.manual : null;
    const muted = settings.blackout === true;
    const strobe = frame?.strobe === true;
    const whiteout = frame?.whiteout === true && !muted;
    const showBrightness = Number.isFinite(Number(settings.brightness)) ? clamp(Number(settings.brightness), 0, 1) : 1;
    const pausedDim = strobe || active?.isPlaying || manual ? 1 : 0.55;
    const outputMaster = (0.45 + 0.55 * showBrightness) * pausedDim;
    const live = !muted && (strobe || whiteout || ((!!active || !!manual) && outputMaster > 0.005));
    if (strobe && !this.strobeWasActive) this.strobeStep = 0;
    this.strobeWasActive = strobe;
    if (strobe) this.strobeStep += 1;
    const strobeColor = strobe ? ((this.strobeStep % 2) === 0 ? [255, 0, 0] : [0, 0, 255]) : null;

    const spin = !!active?.spin;
    const loopValue = active?.loopValue || null;
    const loopColor = active?.loopColor ? hexToRgb(active.loopColor) : null;
    const palette = framePalette(frame);
    const energy = clamp(Number(manual?.energy ?? active?.energy ?? 0.55), 0, 1);
    const spectrum = active?.spectrum || { low: 0.3, mid: 0.2, high: 0.1 };
    const t = now / 1000;
    const beatPhase = clamp(Number(active?.beatPhase ?? 0), 0, 1);
    const beatIndex = Number(active?.beat ?? 0);
    const motion = clamp(Number(settings.motion ?? 1), 0.2, 3);

    // Phrase changes and drops get a short travelling accent.  The full show
    // already exposes section/progress/fill data; these edges make the Govee
    // zones hit the same downbeat moments as the wall.
    const phraseKey = active
      ? `${active.deckId}:${active.trackId}:${active.phraseIndex}:${active.phrase}`
      : null;
    if (phraseKey && phraseKey !== this.lastPhraseKey) {
      this.lastPhraseKey = phraseKey;
      this.phraseFlashAt = now;
    } else if (!phraseKey) {
      this.lastPhraseKey = null;
    }
    const phrasePulse = this.phraseFlashAt ? clamp(1 - (now - this.phraseFlashAt) / 650, 0, 1) : 0;
    if (active?.drop && !this.dropWas) this.dropFlashAt = now;
    this.dropWas = !!active?.drop;
    const dropPulse = this.dropFlashAt ? clamp(1 - (now - this.dropFlashAt) / 850, 0, 1) : 0;

    const context = {
      palette, energy, beatPhase, beatIndex, t,
      phraseProgress: clamp(Number(active?.phraseProgress ?? 0), 0, 1),
      section: active?.phrase || 'Track',
      spectrum, drop: !!active?.drop,
      amplitude: clamp(Number(active?.amplitude ?? energy), 0, 1),
      amplitudeOnset: clamp(Number(active?.amplitudeOnset ?? 0), 0, 1),
      onset: active?.onset || { low: 0, mid: 0, high: 0 },
      fillProgress: clamp(Number(active?.fillProgress ?? 0), 0, 1),
      phraseIndex: Number(active?.phraseIndex ?? 0),
      phrasePulse, dropPulse, motion,
      look: active?.look || active?.baseLook || null,
    };

    let index = 0;
    for (const device of this.devices.values()) {
      const seed = device.seed ?? stablePhase(`${device.ip}:${device.name}`);
      const ctx = { ...context, index, seed };
      const zoneCapable = device.segments > 0 && device.zoneMode !== 'off';
      const zoneBranch = zoneCapable && !strobe && !whiteout && !spin && !loopValue;

      if (!live) {
        device.zonePending = null;
        if (device.on) {
          this._turn(device.ip, false);
          device.on = false;
          device.lastColor = [0, 0, 0];
          device.lastSentAt = now;
          device.lastWholeAt = Date.now();
          // No need to resend while dark.
        }
        index += 1;
        continue;
      }

      if (zoneBranch) {
        let pattern;
        let colors;
        if (manual) {
          pattern = 'manual';
          colors = manualZoneColors({
            segments: device.segments,
            palette: Array.isArray(manual.palette) && manual.palette.length ? manual.palette : palette,
            phase: Number(manual.phase) || 0,
            speed: clamp(Number(manual.speed) || 0, 0, 1),
            energy,
            x: clamp(Number(manual.x) || 0, -1, 1),
            y: clamp(Number(manual.y) || 0, -1, 1),
            index, seed,
          });
        } else {
          const selector = normalizeTubeFx(device.tubeFx);
          if (selector === 'auto') {
            pattern = device.zoneMode === 'fixed'
              ? (TUBE_FX_BY_EFFECT[device.effect] || 'rainbow')
              : chooseTubeFx({
                section: context.section,
                beatIndex,
                phraseIndex: context.phraseIndex,
                t,
                deviceIndex: index,
              });
          } else if (selector === 'look') {
            pattern = TUBE_FX_BY_LOOK[active?.look || active?.baseLook] || chooseTubeFx({
              section: context.section,
              beatIndex,
              phraseIndex: context.phraseIndex,
              t,
              deviceIndex: index,
            });
          } else {
            pattern = selector;
          }
          colors = tubeFxColors(pattern, { ...ctx, segments: device.segments });
        }
        const outputColors = colors.map((c) => c.map((v) => Math.round(clamp(v * outputMaster, 0, 255))));
        if (!device.on) this._wakeDevice(device, averageColors(outputColors));
        device.zonePending = outputColors;
        device.zonePendingAt = now;
        device.zonePattern = pattern;
        device.lastColor = averageColors(outputColors);
        device.lastSentAt = now;
        device.lastZoneColors = device.lastZoneColors || null;
        this.output = {
          live: true,
          mode: 'zones',
          master: Math.round(outputMaster * 1000) / 1000,
          effect: pattern,
          color: device.lastColor.slice(),
          at: now,
        };
        index += 1;
        continue;
      }

      // Whole-light modes (white wash, strobe, spin, loop, or a fixture with
      // zones disabled) cancel any queued zone pattern first.
      device.zonePending = null;

      let shape;
      let color;
      let level;
      if (strobe) {
        // L2 overrides the normal show (and even a white wash) for as long as
        // it is held.  Govee is limited to its own LAN command rate, so this
        // alternates once per accepted update.
        color = strobeColor || [255, 0, 0];
        level = 1;
        shape = 'strobe';
      } else if (whiteout) {
        // The Brick R2 white wash covers the Govee fixtures as well as the
        // Nanoleaf wall, at full white, with no animation tint.
        color = [255, 255, 255];
        level = 1;
        shape = 'white';
      } else if (manual) {
        // Manual VJ mode for fixtures without addressable zones.
        const manualPalette = Array.isArray(manual.palette) && manual.palette.length ? manual.palette : palette;
        const mPhase = Number(manual.phase) || 0;
        const mSpeed = clamp(Number(manual.speed) || 0, 0, 1);
        const mX = clamp(Number(manual.x) || 0, -1, 1);
        const mY = clamp(Number(manual.y) || 0, -1, 1);
        const position = ((mPhase + index * 0.27 + mX * 0.15 + mY * 0.15) % 1 + 1) % 1;
        color = paletteAt(manualPalette, position);
        const ripple = 0.5 + 0.5 * Math.sin(position * Math.PI * 2 + index * 1.7);
        level = clamp(0.55 + 0.35 * mSpeed + 0.25 * energy * (0.5 + 0.5 * ripple), 0.25, 1);
        shape = 'manual';
      } else if (spin) {
        const step = Math.floor(now / 100) + index * 2 + Math.floor(seed * 3);
        const base = SPIN_COLORS[((step % SPIN_COLORS.length) + SPIN_COLORS.length) % SPIN_COLORS.length];
        color = base;
        level = 1;
        shape = 'spin';
      } else if (loopValue) {
        color = loopColor || paletteAt(palette, index * 0.24 + t * 0.3);
        color = mixRgb(color, [255, 255, 255], 0.12);
        level = loopPulse(loopValue, t, index, Number(String(loopValue).split('/').reduce((a, b) => a / b)));
        shape = 'loop';
      } else {
        shape = effectShape(device.effect || 'pulse', ctx);
        color = shape.color;
        level = shape.level;
      }

      // Govee brightness is set to 100 once when a fixture is activated; the
      // actual output level is encoded in RGB, so master/fader/EQ changes are
      // immediate without an extra command per light per frame.
      const outLevel = strobe || whiteout ? 1 : clamp(level * outputMaster, 0, 1);
      const rgb = strobe
        ? color.slice()
        : whiteout
          ? [255, 255, 255]
          : color.map((v) => Math.round(clamp(v * outLevel, 0, 255)));

      if (!device.on) {
        this._wakeDevice(device, rgb);
      } else {
        this._color(device.ip, rgb);
        device.lastWholeAt = Date.now();
      }
      device.lastColor = rgb;
      device.lastSentAt = now;
      this.output = {
        live: true,
        mode: strobe ? 'strobe' : (whiteout ? 'white' : (manual ? 'manual' : (spin ? 'spin' : (loopValue ? 'loop' : device.effect)))),
        master: Math.round(outputMaster * 1000) / 1000,
        effect: strobe ? 'strobe' : (whiteout ? 'white' : (manual ? 'manual' : (spin ? 'spin' : (loopValue ? 'loop' : device.effect)))),
        color: rgb.slice(),
        at: now,
      };
      index += 1;
    }
    if (!live) {
      this.output = { live: false, mode: null, master: 0, effect: null, at: now };
    }
  }
}


module.exports = {
  GoveeService, effectShape, paletteAt, effectForDevice, isPrivateIPv4, SPIN_COLORS,
};
