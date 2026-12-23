'use strict';

const dgram = require('dgram');
const net = require('net');
const os = require('os');
const { EventEmitter } = require('events');
const { normalizeNanoleafLayout } = require('./layout');

const PORT_HTTP = 16021;
const PORT_UDP = 60222;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function httpJson(url, { method = 'GET', body, timeoutMs = 3500 } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  const text = await res.text().catch(() => '');
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  return { status: res.status, ok: res.ok, data };
}

function parseSsdp(message) {
  const text = message.toString('utf8');
  const headers = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  const location = headers.location || headers.Location || '';
  let ip = null;
  let port = null;
  if (location) {
    try {
      const u = new URL(location);
      ip = u.hostname;
      port = Number(u.port || 80);
    } catch { /* ignore */ }
  }
  if (!ip && /nanoleaf/i.test(text)) ip = headers['x-ip'] || null;
  if (!ip) return null;
  if (!/nanoleaf/i.test(text) && port !== PORT_HTTP) return null;
  return { ip, port, location, server: headers.server || headers.ST || headers.st || '', name: headers['x-nanoleaf-name'] || '' };
}

function ssdpSearch(timeoutMs = 2600) {
  return new Promise((resolve) => {
    const found = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = () => {
      try { socket.close(); } catch { /* ignore */ }
      resolve([...found.values()]);
    };
    const timer = setTimeout(done, timeoutMs);
    socket.on('error', () => {});
    socket.on('message', (msg, rinfo) => {
      const parsed = parseSsdp(msg);
      if (parsed) {
        found.set(parsed.ip, { ...parsed, source: 'ssdp' });
      } else if (/nanoleaf/i.test(msg.toString('utf8'))) {
        found.set(rinfo.address, { ip: rinfo.address, port: PORT_HTTP, source: 'ssdp', name: '' });
      }
    });
    socket.bind(() => {
      const targets = ['ssdp:all', 'nanoleaf_ulp_all', 'nanoleaf_lightpanels', 'nanoleaf_aurora', 'nanoleaf_canvas', 'nanoleaf_shapes'];
      let i = 0;
      const sendNext = () => {
        if (i >= targets.length) return;
        const st = targets[i++];
        const message = Buffer.from(
          'M-SEARCH * HTTP/1.1\r\n' +
          'HOST: 239.255.255.250:1900\r\n' +
          'MAN: "ssdp:discover"\r\n' +
          `MX: 1\r\nST: ${st}\r\n\r\n`
        );
        socket.send(message, 0, message.length, 1900, '239.255.255.250', () => setTimeout(sendNext, 90));
      };
      sendNext();
    });
    // Avoid keeping the event loop alive if the timer path fails.
    timer.unref?.();
  });
}

function portOpen(ip, port = PORT_HTTP, timeoutMs = 320) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port });
    const finish = (ok) => { s.removeAllListeners(); s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => finish(false));
    s.once('connect', () => finish(true));
    s.once('error', () => finish(false));
  });
}

function localSubnets() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      const parts = iface.cidr?.split('/');
      if (!parts) continue;
      const prefix = Number(parts[1]);
      if (prefix !== 24) continue; // keep scans small and predictable
      const ip = iface.address.split('.').map(Number);
      const base = ip.slice(0, 3).join('.');
      const count = Math.min(254, Math.pow(2, 32 - prefix) - 2);
      out.push({ base, count });
    }
  }
  return out;
}

async function subnetScan(timeoutMs = 450) {
  const hosts = [];
  for (const sn of localSubnets()) {
    for (let i = 1; i <= sn.count; i++) hosts.push(`${sn.base}.${i}`);
  }
  // The common /24 case is 254 probes. Run in small parallel waves so we do
  // not overwhelm the Wi-Fi link.
  const found = [];
  for (let i = 0; i < hosts.length; i += 96) {
    const batch = hosts.slice(i, i + 96);
    const results = await Promise.all(batch.map(async (ip) => ({ ip, open: await portOpen(ip, PORT_HTTP, timeoutMs) })));
    for (const r of results) if (r.open) found.push({ ip: r.ip, port: PORT_HTTP, source: 'scan' });
  }
  return found;
}

function buildExtControlFrame(panelIds, colors, transition = 1, version = 'v2') {
  const n = Math.min(panelIds.length, colors.length);
  if (String(version).toLowerCase() === 'v1') {
    // NL22 Light Panels: 1 byte nPanels then 7 bytes per panel: panel id (1),
    // nFrames (always 1), R G B W, transition (1 byte, 0.1 s units). Up to 255
    // panels/ids. Old Light Panels use UDP 60221, not 60222.
    const buf = Buffer.alloc(1 + n * 7);
    buf[0] = n & 0xff;
    let o = 1;
    for (let i = 0; i < n; i++) {
      const c = colors[i] || [0, 0, 0];
      buf[o] = Number(panelIds[i]) & 0xff;
      buf[o + 1] = 1; // nFrames
      buf[o + 2] = Math.max(0, Math.min(255, Math.round(c[0])));
      buf[o + 3] = Math.max(0, Math.min(255, Math.round(c[1])));
      buf[o + 4] = Math.max(0, Math.min(255, Math.round(c[2])));
      buf[o + 5] = 0; // white
      buf[o + 6] = Math.max(0, Math.min(255, Math.round(transition)));
      o += 7;
    }
    return buf;
  }
  // v2 (Shapes/Canvas/Lines/Elements, and NL22 in newer firmware): per panel
  // 2-byte id + R G B W (4) + 2-byte transition = 8 bytes. There is NO ninth
  // byte. A 9-byte stride desynchronises the controller after the first panel.
  const buf = Buffer.alloc(2 + n * 8);
  buf.writeUInt16BE(n, 0);
  let o = 2;
  for (let i = 0; i < n; i++) {
    const c = colors[i] || [0, 0, 0];
    buf.writeUInt16BE(panelIds[i], o);
    buf[o + 2] = Math.max(0, Math.min(255, Math.round(c[0])));
    buf[o + 3] = Math.max(0, Math.min(255, Math.round(c[1])));
    buf[o + 4] = Math.max(0, Math.min(255, Math.round(c[2])));
    buf[o + 5] = 0;
    buf.writeUInt16BE(transition, o + 6);
    o += 8;
  }
  return buf;
}

class Nanoleaf extends EventEmitter {
  constructor({ ip = '', token = '', name = '' } = {}) {
    super();
    this.ip = ip;
    this.token = token;
    this.name = name;
    this.layout = null;
    this.panelIds = [];
    this.state = null;
    this.connected = false;
    this.streaming = false;
    this.previousEffect = null;
    this.socket = null;
    this.error = null;
    this.lastFrameAt = 0;
    this.framesSent = 0;
    this.model = '';
    this.extVersion = 'v2';
    this.streamPort = PORT_UDP;
    this.reassertTimer = null;
  }

  get base() { return `http://${this.ip}:${PORT_HTTP}`; }
  get api() { return `${this.base}/api/v1/${this.token}`; }

  async pair(ip, timeoutMs = 18000) {
    if (!ip) throw new Error('Enter the Nanoleaf IP address first.');
    const started = Date.now();
    let last = null;
    while (Date.now() - started < timeoutMs) {
      try {
        const res = await httpJson(`http://${ip}:${PORT_HTTP}/api/v1/new`, { method: 'POST' });
        if (res.status === 200 && res.data?.auth_token) {
          return res.data.auth_token;
        }
        last = `HTTP ${res.status}`;
        if (res.status === 400) {
          // Valid request, not in pairing mode; retry while the user holds
          // the power button.
        }
      } catch (err) {
        last = err.message;
      }
      await sleep(1200);
    }
    throw new Error(`No pairing response (${last || 'timeout'}). Hold the controller power button for 5-7 seconds while pairing.`);
  }

  async connect() {
    if (!this.ip || !this.token) throw new Error('Nanoleaf IP and token are required.');
    const state = await httpJson(`${this.api}/`, { timeoutMs: 3500 });
    if (!state.ok) {
      this.connected = false;
      throw new Error(state.status === 403 || state.status === 401
        ? 'Nanoleaf rejected the token. Pair again by holding its power button.'
        : `Nanoleaf API returned HTTP ${state.status}`);
    }
    const layoutRaw = await httpJson(`${this.api}/panelLayout/layout`, { timeoutMs: 3500 });
    if (!layoutRaw.ok) throw new Error(`Could not read Nanoleaf layout (HTTP ${layoutRaw.status})`);
    const layout = normalizeNanoleafLayout(layoutRaw.data);
    if (!layout.panels.length) throw new Error('Nanoleaf reports no panels in its layout.');
    this.state = state.data;
    this.layout = layout;
    this.panelIds = layout.panels.map((p) => p.id);
    this.model = String(state.data?.model || '');
    // Light Panels (NL22) use the original v1 streaming protocol and return
    // their UDP endpoint (normally 60221) from the extControl PUT. Shapes,
    // Canvas, Lines and Elements use v2 on 60222.
    this.extVersion = /^NL22$/i.test(this.model) ? 'v1' : 'v2';
    this.streamPort = this.extVersion === 'v1' ? 60221 : PORT_UDP;
    if (this.reassertTimer) { clearTimeout(this.reassertTimer); this.reassertTimer = null; }
    this.previousEffect = state.data?.effects?.select || null;
    this.fallbackEffect = (state.data?.effects?.list || []).find((e) => e !== 'ExtControl') || null;
    this.connected = true;
    this.streaming = false;
    this.error = null;
    this.emit('connected', this.info());
    return this.info();
  }

  async heartbeat(timeoutMs = 2500) {
    const state = await httpJson(`${this.api}/`, { timeoutMs });
    if (!state.ok) {
      throw new Error(state.status === 403 || state.status === 401
        ? 'Nanoleaf rejected the token. Pair again by holding its power button.'
        : `Nanoleaf API returned HTTP ${state.status}`);
    }
    this.state = state.data;
    return true;
  }

  info() {
    return {
      ip: this.ip, token: this.token, name: this.name,
      connected: this.connected, streaming: this.streaming,
      error: this.error, panelCount: this.panelIds.length,
      panelIds: this.panelIds,
      layout: this.layout,
      effect: this.state?.effects?.select || null,
      brightness: this.state?.brightness?.value ?? null,
      on: this.state?.on?.value ?? null,
      framesSent: this.framesSent,
      lastFrameAt: this.lastFrameAt,
      model: this.model,
      extVersion: this.extVersion,
      streamPort: this.streamPort,
    };
  }

  async enableStreaming(options = {}) {
    if (!this.connected) throw new Error('Connect to the Nanoleaf first.');
    this.previousEffect = this.previousEffect && this.previousEffect !== 'ExtControl' ? this.previousEffect : null;
    // Make sure the panels are switched on.
    if (this.state?.on?.value === false) {
      await httpJson(`${this.api}/state`, { method: 'PUT', body: { on: { value: true } } }).catch(() => {});
    }
    const res = await httpJson(`${this.api}/effects`, {
      method: 'PUT',
      body: { write: { command: 'display', animType: 'extControl', extControlVersion: this.extVersion } },
    });
    if (!res.ok) {
      throw new Error(`Nanoleaf refused extControl (HTTP ${res.status}). This controller may need a firmware update or may not support streaming.`);
    }
    if (this.extVersion === 'v1') {
      const port = Number(res.data?.streamControlPort);
      if (Number.isFinite(port) && port > 0) this.streamPort = port;
      if (res.data?.streamControlIpAddr) this.streamIp = res.data.streamControlIpAddr;
    }
    this.streaming = true;
    this.error = null;
    this.emit('streaming', true);
    // Old NL22 Light Panels sometimes accept the first extControl PUT and
    // then sit in their previous native effect until the command is sent once
    // more.  A single delayed re-assert makes startup reliable without
    // interrupting the live UDP stream; it is not a recurring refresh.
    if (!options.reassert && this.extVersion === 'v1') {
      if (this.reassertTimer) clearTimeout(this.reassertTimer);
      this.reassertTimer = setTimeout(() => {
        this.reassertTimer = null;
        if (!this.connected || !this.streaming) return;
        this.enableStreaming({ reassert: true }).catch(() => {});
      }, 3000);
      if (this.reassertTimer.unref) this.reassertTimer.unref();
    }
    return true;
  }

  async disableStreaming(restore = true) {
    if (this.reassertTimer) { clearTimeout(this.reassertTimer); this.reassertTimer = null; }
    this.streaming = false;
    if (this.socket) {
      try { this.socket.close(); } catch { /* ignore */ }
      this.socket = null;
    }
    if (restore && this.connected) {
      const effect = this.previousEffect || this.fallbackEffect;
      if (effect && effect !== 'ExtControl') {
        await httpJson(`${this.api}/effects`, { method: 'PUT', body: { select: effect } }).catch(() => {});
      }
    }
    this.emit('streaming', false);
  }

  sendFrame(colors, transition = 1) {
    if (!this.connected || !this.streaming || !this.panelIds.length) return 0;
    const n = Math.min(this.panelIds.length, colors.length);
    const buf = buildExtControlFrame(this.panelIds, colors, transition, this.extVersion);
    if (!this.socket) {
      const socket = dgram.createSocket('udp4');
      socket.on('error', (err) => { this.error = err.message; });
      this.socket = socket;
    }
    this.socket.send(buf, 0, buf.length, this.streamPort || PORT_UDP, this.streamIp || this.ip, (err) => {
      if (err) this.error = err.message;
    });
    this.framesSent++;
    this.lastFrameAt = Date.now();
    return n;
  }
}

async function discoverNanoleaf({ timeoutMs = 2800, scan = true } = {}) {
  let found = [];
  try { found = await ssdpSearch(timeoutMs); } catch { found = []; }
  const byIp = new Map(found.map((d) => [d.ip, d]));
  if (scan) {
    try {
      for (const d of await subnetScan()) if (!byIp.has(d.ip)) byIp.set(d.ip, d);
    } catch { /* best effort */ }
  }
  return [...byIp.values()];
}

module.exports = { Nanoleaf, discoverNanoleaf, buildExtControlFrame, PORT_HTTP, PORT_UDP, parseSsdp, httpJson };
