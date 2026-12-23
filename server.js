#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const { loadConfig, saveConfig, deepMerge } = require('./src/config');
const { ShowEngine } = require('./src/showEngine');
const { LibraryService } = require('./src/libraryClient');
const { ProlinkService, ipv4Interfaces } = require('./src/prolink');
const { Nanoleaf, discoverNanoleaf } = require('./src/nanoleaf');
const { NanoleafCluster } = require('./src/nanoleafCluster');
const { Simulator } = require('./src/simulator');
const { GoveeService } = require('./src/govee');
const { waveformDetailPayload } = require('./src/waveformDetail');
const { makeDemoLayout } = require('./src/layout');

const PORT = Number(process.env.PORT || 4780);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const config = loadConfig();

const logs = [];
function log(level, ...args) {
  const text = args.map((a) => (typeof a === 'string' ? a : a?.message || JSON.stringify(a))).join(' ');
  const entry = { at: Date.now(), level, text };
  logs.push(entry);
  if (logs.length > 400) logs.shift();
  const line = `[${new Date(entry.at).toISOString().slice(11, 19)}] ${level.toUpperCase()} ${text}`;
  if (level === 'error') console.error(line); else console.log(line);
  broadcast({ type: 'log', log: entry });
}

const engine = new ShowEngine({ layout: makeDemoLayout(), settings: config.show });
const govee = new GoveeService({
  enabled: config.govee?.enabled !== false,
  devices: config.govee?.devices || [],
  discovery: config.govee?.discovery !== false,
  turnOffOnStart: config.govee?.turnOffOnStart !== false,
  apiKey: config.govee?.apiKey || '',
  mapSubnets: config.govee?.mapSubnets || [],
  log,
});
const library = new LibraryService();
library.state.configured = config.library?.volume || null;
// Migrate the original single-controller config to the controller list.
function configControllers() {
  const n = config.nanoleaf || {};
  const list = Array.isArray(n.controllers) ? n.controllers.filter((c) => c && c.ip && c.token) : [];
  if (list.length) return list;
  return n.ip && n.token ? [{ ip: n.ip, token: n.token, name: n.name || '' }] : [];
}
const nanoleaf = new NanoleafCluster({ controllers: configControllers() });
// Persist the controller list so adding a second/third controller never
// overwrites the first one (the old single-controller config only had one).
if (nanoleaf.controllers.length) {
  try {
    const list = nanoleaf.services.map((s) => ({ ip: s.ip, token: s.token, name: s.name }));
    config.nanoleaf = {
      ...config.nanoleaf, controllers: list,
      ip: nanoleaf.primary?.ip || '', token: nanoleaf.primary?.token || '', name: nanoleaf.primary?.name || '',
    };
    saveConfig(config);
  } catch { /* read-only config should not prevent boot */ }
}

function saveNanoleafConfig() {
  const controllers = nanoleaf.services.map((s) => ({ ip: s.ip, token: s.token, name: s.name }));
  const primary = nanoleaf.primary;
  config.nanoleaf = {
    ...config.nanoleaf,
    controllers,
    ip: primary?.ip || '',
    token: primary?.token || '',
    name: primary?.name || '',
  };
  saveConfig(config);
}

function saveGoveeConfig() {
  try {
    config.govee = {
      ...(config.govee || {}),
      devices: govee.list().map((device) => ({
        ip: device.ip,
        name: device.name,
        sku: device.sku,
        model: device.model,
        effect: device.effect,
        segments: device.segments,
        zoneMode: device.zoneMode,
        tubeFx: device.tubeFx,
        source: device.source,
      })),
    };
    saveConfig(config);
  } catch { /* read-only config should not prevent the show */ }
}
govee.on('change', () => {
  saveGoveeConfig();
  broadcastState();
});
const simulator = new Simulator({ engine, library });
let mode = config.ui?.mode === 'sim' ? 'sim' : 'live';
engine.setMode(mode);

// ---------------------------------------------------------------------------
// WebSocket fan-out

let wss = null;
const clients = new Set();
function broadcast(msg) {
  if (!wss) return;
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) {
    if (ws.readyState === 1) {
      try { ws.send(data); } catch { /* client went away */ }
    }
  }
}

function publicTrack(track) {
  if (!track) return null;
  return {
    id: track.id, title: track.title, artist: track.artist, album: track.album,
    bpm: track.bpm, durationMs: track.durationMs, key: track.key, genre: track.genre,
    waveform: track.waveform, cues: track.cues, structure: track.structure,
    beatGrid: track.beatGrid, source: track.source, demoCues: !!track.demoCues,
  };
}

function nanoleafPublic() {
  return nanoleaf.info();
}

function snapshot() {
  const frame = engine.currentFrame || engine.idleFrame(Date.now());
  const activeDeck = frame.active ? engine.decks.get(frame.active.deckId) : null;
  return {
    type: 'snapshot',
    at: Date.now(),
    mode,
    whiteout: engine.whiteout,
    frame,
    layout: engine.layout,
    track: publicTrack(activeDeck?.track),
    activeDeckId: frame.active?.deckId ?? null,
    // The Brick shows up to two deck waveform lanes at once.  Lanes are the
    // most relevant loaded decks (playing/on-air first), ordered by deck id.
    lanes: engine.displayDecks().map((d) => ({ deckId: d.id, track: publicTrack(d.track) })),
    decks: engine.publicState().decks,
    prolink: {
      connected: prolink?.connected || false,
      connecting: prolink?.connecting || false,
      error: prolink?.error || null,
      interface: prolink?.interfaceName || null,
      address: prolink?.interfaceAddress || null,
      devices: prolink ? [...prolink.devices.values()] : [],
      vcdjId: config.prolink?.vcdjId || 5,
    },
    nanoleaf: nanoleafPublic(),
    govee: govee.info(),
    simulator: simulator.info(),
    library: {
      volumes: library.state.volumes.map((v) => ({ name: v.name, root: v.root, oneLibrary: v.oneLibrary })),
      open: library.state.open,
      error: library.state.error,
      configured: config.library?.volume || null,
    },
    settings: engine.settings,
    interfaces: ipv4Interfaces().map(({ name, info }) => ({ name, address: info.address, cidr: info.cidr })),
    logs: logs.slice(-80),
  };
}

function broadcastState() {
  broadcast(snapshot());
}

function sendEvent(evt) {
  const label = eventLabel(evt);
  log('info', label);
  broadcast({ type: 'event', event: evt, label });
  broadcastState();
}

function eventLabel(evt) {
  switch (evt.type) {
    case 'cue': return `Cue ${evt.cue.letter || ''} • ${evt.cue.name || ''}`;
    case 'spinStart': return 'Spin back / reverse';
    case 'spinEnd': return 'Spin back released';
    case 'drop': return `Drop • ${evt.phrase}`;
    case 'phrase': return `Phrase • ${evt.phrase.type}`;
    case 'loopStart': return 'Loop in';
    case 'loopSize': return `Loop ${evt.value || ''}`.trim();
    case 'loopEnd': return 'Loop out';
    case 'jumpForward': return 'Jump forward';
    case 'jumpBack': return 'Jump back';
    default: return evt.type;
  }
}

// ---------------------------------------------------------------------------
// Services

let prolink = null;
let prolinkOp = Promise.resolve();
let tickTimer = null;
let lastTrackKey = null;

function setMode(next) {
  if (next !== 'live' && next !== 'sim') throw new Error('Unknown mode');
  mode = next;
  engine.setMode(next);
  config.ui = { ...(config.ui || {}), mode };
  saveConfig(config);
  if (next === 'sim' && simulator.track && !simulator.timer) {
    // The operator can press play in the simulator; don't auto-start audio.
  }
  if (next !== 'sim') simulator.pause();
  lastTrackKey = null;
  broadcastState();
}

async function setupNanoleaf({ autoStream = true } = {}) {
  if (!nanoleaf.controllers.length) {
    engine.setLayout(makeDemoLayout());
    return;
  }
  const results = await nanoleaf.connectAll();
  for (const r of results) {
    if (r.ok) {
      const svc = nanoleaf.services.find((x) => x.ip === r.ip);
      log('info', `Nanoleaf connected at ${svc?.ip} (${svc?.panelIds.length || 0} light panels).`);
    } else {
      log('warn', `Nanoleaf ${r.ip}: ${r.error}`);
    }
  }
  engine.setLayout(nanoleaf.layout || makeDemoLayout());
  if (nanoleaf.layout) {
    log('info', `Nanoleaf active layout: ${nanoleaf.controllers.length} controller${nanoleaf.controllers.length === 1 ? '' : 's'}, ${nanoleaf.panelCount} light panels.`);
  }
  if (autoStream && nanoleaf.connected) {
    try {
      await nanoleaf.enableStreaming();
      log('info', 'Nanoleaf external control enabled.');
    } catch (err) {
      nanoleaf.error = err.message;
      log('warn', `Nanoleaf streaming: ${err.message}`);
    }
  }
  broadcastState();
}

function startProlink() {
  // Serialize stop/start so two UI actions (Reconnect + interface change)
  // cannot leave an untracked network announcing beside the current one.
  const op = prolinkOp.then(async () => {
    if (prolink) {
      await prolink.stop().catch(() => {});
      engine.setProlinkConnected(false);
    }
    const service = new ProlinkService({
      engine,
      settings: config.prolink || {},
      logger: { warn: (...a) => log('warn', ...a), error: (...a) => log('error', ...a), info: () => {} },
    });
    prolink = service;
    service.on('state', () => {
      if (prolink !== service) return;
      engine.setProlinkConnected(service.connected);
      broadcastState();
    });
    service.on('track-load-error', (e) => log('warn', `Track analysis unavailable (deck ${e.deckId}): ${e.message}`));
    await service.start();
    engine.setProlinkConnected(service.connected);
    if (prolink.connected) {
      log('info', `Pro DJ Link online on ${prolink.interfaceName} (${prolink.interfaceAddress}) as virtual CDJ ${config.prolink.vcdjId || 5}.`);
    } else if (prolink.error) {
      log('warn', `Pro DJ Link: ${prolink.error}`);
    }
    broadcastState();
  });
  prolinkOp = op.catch(() => {});
  return op;
}

// Light output is decoupled from UI state broadcasts.  The light loop runs
// at 20 Hz normally, and at 30 Hz while a loop, spinback or scrub is active so
// short loops (1/8, 1/4) can strobe at their real rate.  The dashboard still
// receives full frame/deck snapshots at 10 Hz; the Brick UI polls even slower.
const LIGHT_FRAME_MS = 50;
const LOOP_FRAME_MS = 33;
const FRAME_BROADCAST_MS = 100;

function startEngineLoop() {
  if (tickTimer) clearTimeout(tickTimer);
  log('info', `Light output: ${Math.round(1000 / LIGHT_FRAME_MS)} Hz (${Math.round(1000 / LOOP_FRAME_MS)} Hz while looping/strobing); UI ${Math.round(1000 / FRAME_BROADCAST_MS)} Hz.`);
  let lastFrameBroadcastAt = 0;
  const tick = () => {
    const now = Date.now();
    const frame = engine.tick(now);
    if (nanoleaf.streaming && nanoleaf.connected) {
      nanoleaf.sendFrame(frame.panels.map((p) => p.color), frame.transition ?? 0);
    }
    govee.applyFrame(frame, now, engine.settings);
    // Push the now-playing track whenever the focused deck changes, so the UI
    // can draw its waveform and cue markers.
    const active = frame.active;
    const key = active ? `${active.deckId}:${active.trackId}` : null;
    if (key !== lastTrackKey) {
      lastTrackKey = key;
      const d = active ? engine.decks.get(active.deckId) : null;
      broadcast({ type: 'track', track: publicTrack(d?.track), deckId: d?.id ?? null });
    }
    if (now - lastFrameBroadcastAt >= FRAME_BROADCAST_MS) {
      lastFrameBroadcastAt = now;
      broadcast({
        type: 'frame',
        at: now,
        frame,
        decks: engine.publicState().decks,
        nanoleaf: nanoleafPublic(),
        govee: govee.info(),
        simulator: simulator.info(),
      });
    }
    const fast = !!frame.strobe
      || !!(active && (active.loop || active.spin || active.scrub))
      || !!(frame.manual && frame.manual.active);
    tickTimer = setTimeout(tick, fast ? LOOP_FRAME_MS : LIGHT_FRAME_MS);
  };
  tickTimer = setTimeout(tick, 0);
}

// ---------------------------------------------------------------------------
// Nanoleaf recovery watchdog
//
// Old NL22 controllers — especially 192.168.100.132 — can still be booting or
// rejoining Wi-Fi when the service starts, and extControl can also drop after a
// controller restart.  Keep a lightweight HTTP heartbeat per controller and
// reconnect/enable streaming automatically instead of leaving it dark until a
// manual RESTREAM or service restart.  A controller is only declared offline
// after two consecutive failed heartbeats so a single slow reply does not
// interrupt the show.

let nanoleafWatchdogTimer = null;
let nanoleafWatchdogBusy = false;

async function nanoleafWatchdogTick() {
  if (nanoleafWatchdogBusy || !nanoleaf.controllers.length) return;
  nanoleafWatchdogBusy = true;
  let changed = false;
  try {
    for (const service of nanoleaf.services) {
      if (!service.token) continue;
      if (service.connected) {
        try {
          await service.heartbeat(3000);
          service._heartbeatMisses = 0;
        } catch (err) {
          service._heartbeatMisses = (service._heartbeatMisses || 0) + 1;
          service.error = err.message;
          if (service._heartbeatMisses < 2) continue;
          log('warn', `Nanoleaf ${service.ip} connection lost; retrying automatically.`);
          await service.disableStreaming(false).catch(() => {});
          service.connected = false;
          changed = true;
          continue;
        }
      }
      if (!service.connected) {
        try {
          await Promise.race([
            service.connect(),
            new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out connecting to ${service.ip}`)), 4500)),
          ]);
          service._heartbeatMisses = 0;
          await service.enableStreaming();
          log('info', `Nanoleaf ${service.ip} reconnected automatically (${service.panelIds.length} light panels).`);
          changed = true;
        } catch (err) {
          service.error = err.message || String(err);
          service.connected = false;
        }
      } else if (!service.streaming) {
        try {
          await service.enableStreaming();
          log('info', `Nanoleaf ${service.ip} external control re-enabled automatically.`);
          changed = true;
        } catch (err) {
          service.error = err.message;
        }
      }
    }
    if (changed) {
      nanoleaf.refreshAggregate();
      engine.setLayout(nanoleaf.layout || makeDemoLayout());
      broadcastState();
    }
  } finally {
    nanoleafWatchdogBusy = false;
  }
}

function startNanoleafWatchdog() {
  if (nanoleafWatchdogTimer) return;
  nanoleafWatchdogTimer = setInterval(() => {
    nanoleafWatchdogTick().catch((err) => log('warn', `Nanoleaf watchdog: ${err.message}`));
  }, 10000);
  if (nanoleafWatchdogTimer.unref) nanoleafWatchdogTimer.unref();
}

// ---------------------------------------------------------------------------
// HTTP server

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': 'http://localhost',
  });
  res.end(data);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error('Request too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Invalid JSON body'); }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

async function handleApi(req, res, url) {
  const route = url.pathname;
  if (req.method === 'GET' && route === '/api/bootstrap') {
    return json(res, 200, snapshot());
  }
  if (req.method === 'GET' && route === '/api/waveform') {
    const raw = url.searchParams.get('deck');
    const numeric = Number(raw);
    const deck = engine.decks.get(Number.isFinite(numeric) ? numeric : raw);
    if (!deck?.track) return json(res, 404, { ok: false, error: 'No track on deck' });
    return json(res, 200, waveformDetailPayload(deck.track));
  }
  if (req.method === 'GET' && route === '/api/library/tracks') {
    const q = url.searchParams.get('q') || '';
    try {
      const tracks = library.isOpen() ? await library.list(q) : [];
      return json(res, 200, { tracks, error: library.state.error });
    } catch (err) {
      return json(res, 200, { tracks: [], error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/library/open') {
    const body = await readJson(req);
    try {
      const result = await library.open(body.volume || undefined);
      config.library = { ...(config.library || {}), volume: result.volume.root };
      saveConfig(config);
      library.state.configured = result.volume.root;
      log('info', `Opened library ${result.volume.name} (${result.count} tracks).`);
      broadcastState();
      return json(res, 200, { ok: true, volume: result.volume, count: result.count });
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/mode') {
    const body = await readJson(req);
    setMode(body.mode);
    return json(res, 200, { ok: true, mode });
  }
  if (req.method === 'POST' && route === '/api/govee/scan') {
    const body = await readJson(req).catch(() => ({}));
    const result = await govee.scan(Number(body.timeoutMs) || 2500);
    broadcastState();
    return json(res, 200, { ok: true, govee: result });
  }
  if (req.method === 'POST' && route === '/api/govee/devices') {
    const body = await readJson(req).catch(() => ({}));
    if (!body.ip) return json(res, 400, { ok: false, error: 'Govee IP is required' });
    const device = govee.addDevice({
      ip: body.ip,
      name: body.name || undefined,
      sku: body.sku || body.model || undefined,
      model: body.model || body.sku || undefined,
      effect: body.effect || undefined,
      tubeFx: body.tubeFx || body.fx || undefined,
      source: 'manual',
    }, { source: 'manual' });
    if (!device) return json(res, 400, { ok: false, error: 'Use a private IPv4 address for the Govee light' });
    saveGoveeConfig();
    broadcastState();
    return json(res, 201, { ok: true, govee: govee.info() });
  }
  if (req.method === 'POST' && route === '/api/govee/remove') {
    const body = await readJson(req).catch(() => ({}));
    const removed = govee.removeDevice(body.ip || '');
    if (!removed) return json(res, 404, { ok: false, error: 'Govee light not found' });
    saveGoveeConfig();
    broadcastState();
    return json(res, 200, { ok: true, govee: govee.info() });
  }

  if (req.method === 'POST' && route === '/api/govee/fx') {
    const body = await readJson(req).catch(() => ({}));
    if (!body.ip) return json(res, 400, { ok: false, error: 'Govee IP is required' });
    const device = govee.setTubeFx(body.ip, body.tubeFx ?? body.fx);
    if (!device) return json(res, 404, { ok: false, error: 'Govee light not found' });
    saveGoveeConfig();
    log('info', `Govee ${device.name}: tube FX set to ${device.tubeFx}.`);
    broadcastState();
    return json(res, 200, { ok: true, govee: govee.info(), device: govee.list().find((d) => d.ip === device.ip) });
  }
  if (req.method === 'POST' && route === '/api/govee/config') {
    const body = await readJson(req).catch(() => ({}));
    if (body.apiKey !== undefined) {
      const key = String(body.apiKey || '').trim();
      govee.setApiKey(key);
      config.govee = { ...(config.govee || {}), apiKey: key };
      saveConfig(config);
    }
    if (Array.isArray(body.mapSubnets)) {
      const subnets = body.mapSubnets
        .map((s) => String(s || '').trim())
        .filter((s) => /^\d{1,3}(\.\d{1,3}){2}$/.test(s));
      govee.mapSubnets = subnets;
      config.govee = { ...(config.govee || {}), mapSubnets: subnets };
      saveConfig(config);
    }
    broadcastState();
    return json(res, 200, { ok: true, govee: govee.info() });
  }
  if (req.method === 'POST' && route === '/api/govee/map') {
    const body = await readJson(req).catch(() => ({}));
    const active = engine.currentFrame?.active;
    if (!body.force && active?.isPlaying) {
      return json(res, 409, { ok: false, error: 'Pause/stop the playing deck before cloud-assisted Govee mapping (it briefly recolours the lights).' });
    }
    try {
      const result = await govee.mapLanLights({ timeoutMs: Number(body.timeoutMs) || 3500 });
      saveGoveeConfig();
      log('info', `Govee cloud-assisted mapping: ${result.mapped}/${result.total} light(s) found on LAN.`);
      broadcastState();
      return json(res, 200, { ok: true, map: result, govee: govee.info() });
    } catch (err) {
      log('warn', `Govee mapping failed: ${err.message}`);
      return json(res, 400, { ok: false, error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/white') {
    const body = await readJson(req);
    const enabled = body.enabled === undefined ? !engine.whiteout : !!body.enabled;
    engine.setWhiteout(enabled);
    log('info', `White wash ${enabled ? 'on' : 'off'}.`);
    broadcastState();
    return json(res, 200, { ok: true, whiteout: engine.whiteout });
  }
  if (req.method === 'POST' && route === '/api/strobe') {
    const body = await readJson(req).catch(() => ({}));
    const was = engine.strobeActive;
    const enabled = body.enabled === undefined ? !was : !!body.enabled;
    engine.setStrobe(enabled);
    if (enabled !== was) log('info', `Red/blue strobe ${enabled ? 'on' : 'off'}.`);
    return json(res, 200, { ok: true, strobe: engine.strobeActive });
  }
  if (req.method === 'POST' && route === '/api/manual') {
    const body = await readJson(req).catch(() => ({}));
    engine.setManualInput({ x: body.x, y: body.y, engaged: body.engaged === true });
    return json(res, 200, { ok: true, active: engine.manualActive(Date.now()) });
  }
  if (req.method === 'POST' && route === '/api/show') {
    const body = await readJson(req);
    const allowed = ['theme', 'brightness', 'intensity', 'punch', 'blackout', 'motion'];
    const patch = {};
    for (const k of allowed) if (body[k] !== undefined) patch[k] = body[k];
    if (patch.theme !== undefined && patch.theme !== 'auto' && !['aurora', 'solar', 'glacier', 'ultraviolet', 'ember', 'prism', 'acid', 'noir'].includes(patch.theme)) {
      return json(res, 400, { ok: false, error: 'Unknown theme' });
    }
    if (patch.brightness !== undefined) patch.brightness = Math.max(0, Math.min(1, Number(patch.brightness)));
    if (patch.intensity !== undefined) patch.intensity = Math.max(0, Math.min(1, Number(patch.intensity)));
    if (patch.motion !== undefined) patch.motion = Math.max(0.2, Math.min(2, Number(patch.motion)));
    engine.setSettings(patch);
    config.show = { ...config.show, ...patch };
    saveConfig(config);
    broadcastState();
    return json(res, 200, { ok: true, settings: engine.settings });
  }
  if (req.method === 'POST' && route === '/api/sim/load') {
    const body = await readJson(req);
    try {
      if (mode !== 'sim') setMode('sim');
      const track = await simulator.loadTrack(body.trackId);
      log('info', `Simulator loaded ${track.artist} — ${track.title}`);
      broadcast({ type: 'track', track: publicTrack(track), deckId: simulator.deckId });
      broadcastState();
      return json(res, 200, { ok: true, track: publicTrack(track) });
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/sim/control') {
    const body = await readJson(req);
    try {
      if (!simulator.track) throw new Error('No simulator track loaded');
      switch (body.action) {
        case 'play': simulator.play(); break;
        case 'pause': simulator.pause(); break;
        case 'seek': simulator.seek(body.positionMs); break;
        case 'cue': simulator.cue(body.index); break;
        case 'drop': simulator.jumpToDrop(); break;
        case 'spinback': simulator.spinBack(); break;
        case 'loop': simulator.toggleLoop(); break;
        default: throw new Error(`Unknown simulator action: ${body.action}`);
      }
      broadcastState();
      return json(res, 200, { ok: true, simulator: simulator.info() });
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/discover') {
    const body = await readJson(req).catch(() => ({}));
    log('info', 'Searching the LAN for Nanoleaf controllers…');
    const found = await discoverNanoleaf({ timeoutMs: Number(body.timeoutMs) || 2200, scan: body.scan !== false });
    return json(res, 200, { ok: true, found });
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/pair') {
    const body = await readJson(req);
    const ip = body.ip || nanoleaf.ip;
    if (!ip) return json(res, 400, { ok: false, error: 'Nanoleaf IP is required' });
    try {
      // Pair with the entered/first controller. Existing controllers remain
      // paired; holding a second controller's power button and pairing it adds
      // another output.
      const token = await new Nanoleaf({ ip }).pair(ip);
      nanoleaf.addController({ ip, token, name: body.name || '' });
      saveNanoleafConfig();
      await setupNanoleaf({ autoStream: true });
      const svc = nanoleaf.services.find((x) => x.ip === ip);
      log('info', `Nanoleaf ${ip} paired (${svc?.panelIds.length || 0} light panels) and streaming enabled across ${nanoleaf.controllers.length} controller${nanoleaf.controllers.length === 1 ? '' : 's'}.`);
      broadcastState();
      return json(res, 200, { ok: true, nanoleaf: nanoleafPublic() });
    } catch (err) {
      log('warn', `Nanoleaf pairing failed: ${err.message}`);
      broadcastState();
      return json(res, 400, { ok: false, error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/connect') {
    const body = await readJson(req);
    const ip = body.ip || nanoleaf.ip;
    const existing = nanoleaf.services.find((x) => x.ip === ip);
    const token = body.token || existing?.token;
    if (!ip || !token) return json(res, 400, { ok: false, error: 'Nanoleaf IP and token are required' });
    nanoleaf.addController({ ip, token, name: body.name || existing?.name || '' });
    saveNanoleafConfig();
    await setupNanoleaf({ autoStream: body.stream !== false });
    broadcastState();
    return json(res, 200, { ok: nanoleaf.connected, nanoleaf: nanoleafPublic() });
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/remove') {
    const body = await readJson(req);
    const removed = nanoleaf.removeController(body.ip);
    if (!removed) return json(res, 404, { ok: false, error: 'Controller not found' });
    saveNanoleafConfig();
    await setupNanoleaf({ autoStream: true });
    broadcastState();
    return json(res, 200, { ok: true, nanoleaf: nanoleafPublic() });
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/stream') {
    const body = await readJson(req);
    try {
      if (body.enabled) {
        if (!nanoleaf.connected) await setupNanoleaf({ autoStream: false });
        await nanoleaf.enableStreaming();
        log('info', `Nanoleaf streaming enabled on ${nanoleaf.services.filter((s) => s.streaming).length} controller(s).`);
      } else {
        await nanoleaf.disableStreaming(true);
        log('info', 'Nanoleaf streaming stopped; previous effect(s) restored.');
      }
      broadcastState();
      return json(res, 200, { ok: true, nanoleaf: nanoleafPublic() });
    } catch (err) {
      nanoleaf.error = err.message;
      return json(res, 400, { ok: false, error: err.message });
    }
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/refresh') {
    const results = await nanoleaf.refreshStreaming();
    const failed = results.filter((r) => !r.ok);
    if (failed.length) log('warn', `Nanoleaf restream: ${failed.map((f) => `${f.ip}: ${f.error}`).join('; ')}`);
    else log('info', `Nanoleaf external control re-asserted on ${results.length} controller(s).`);
    broadcastState();
    return json(res, failed.length ? 207 : 200, { ok: failed.length === 0, results, nanoleaf: nanoleafPublic() });
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/disconnect') {
    await nanoleaf.disableStreaming(true).catch(() => {});
    for (const svc of nanoleaf.services) { svc.connected = false; svc.layout = null; }
    nanoleaf.refreshAggregate();
    engine.setLayout(makeDemoLayout());
    broadcastState();
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && route === '/api/nanoleaf/test') {
    const body = await readJson(req);
    const color = Array.isArray(body.color) ? body.color : [0, 245, 212];
    if (!nanoleaf.streaming) return json(res, 400, { ok: false, error: 'Nanoleaf streaming is not enabled' });
    nanoleaf.sendFrame(engine.layout.panels.map(() => color), 0);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && route === '/api/prolink/config') {
    const body = await readJson(req);
    const allowed = ['interface', 'vcdjId', 'enabled', 'fullStartup'];
    const next = { ...config.prolink };
    for (const k of allowed) if (body[k] !== undefined) next[k] = body[k];
    next.vcdjId = Math.max(1, Math.min(6, Number(next.vcdjId) || 5));
    config.prolink = next;
    saveConfig(config);
    await startProlink();
    return json(res, 200, { ok: true, prolink: snapshot().prolink });
  }
  if (req.method === 'POST' && route === '/api/prolink/reconnect') {
    await startProlink();
    return json(res, 200, { ok: true, prolink: snapshot().prolink });
  }
  if (req.method === 'POST' && route === '/api/log') {
    const body = await readJson(req);
    log(body.level === 'error' ? 'error' : 'info', body.message || '');
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { ok: false, error: 'API route not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `localhost:${PORT}`}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET') {
      serveStatic(req, res, url.pathname);
    } else {
      res.writeHead(405); res.end('Method not allowed');
    }
  } catch (err) {
    log('error', err.message);
    if (!res.headersSent) json(res, 500, { ok: false, error: err.message });
    else res.end();
  }
});

wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  try { ws.send(JSON.stringify(snapshot())); } catch { /* ignore */ }
});

// A library-internal timer can still fire in the microsecond between
// disconnect() and close(). Keep the dashboard and lights alive for that known
// benign race, but surface and terminate on anything else.
process.on('uncaughtException', (err) => {
  if (err && err.code === 'ERR_SOCKET_DGRAM_NOT_RUNNING') {
    log('warn', 'Pro DJ Link socket closed during a reconnect; keeping the show running.');
    return;
  }
  log('error', `Uncaught exception: ${err?.stack || err}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  log('warn', `Unhandled rejection: ${err?.stack || err}`);
});

engine.on('event', (evt) => sendEvent(evt));
engine.on('track', () => { lastTrackKey = null; });
engine.on('layout', () => broadcast({ type: 'layout', layout: engine.layout }));
nanoleaf.on('connected', () => broadcastState());
nanoleaf.on('streaming', (on) => { log('info', `Nanoleaf streaming ${on ? 'enabled' : 'disabled'}.`); broadcastState(); });
simulator.on('state', () => { /* frame loop broadcasts state */ });

// ---------------------------------------------------------------------------
// Boot

(async () => {
  if (config.prolink?.enabled !== false) await startProlink();
  engine.setLayout(makeDemoLayout());
  await setupNanoleaf({ autoStream: true });
  startNanoleafWatchdog();
  govee.start();
  startEngineLoop();

  // The Mac can move between Wi-Fi networks (for example DJ router → Nanoleaf
  // router) while the app stays open. PRO DJ Link holds the interface address
  // it was bound to at connect time, so status packets stop reaching us even
  // though broadcast announcements still arrive. Detect that address change
  // and rejoin automatically.
  setInterval(() => {
    if (!prolink?.connected || prolink.connecting) return;
    const current = ipv4Interfaces().find((i) => i.name === prolink.interfaceName);
    if (current && current.info.address !== prolink.interfaceAddress) {
      log('info', `Network changed on ${current.name} (${prolink.interfaceAddress} → ${current.info.address}); rejoining PRO DJ LINK.`);
      startProlink().catch((err) => log('warn', `Auto-rejoin failed: ${err.message}`));
    }
  }, 4000);

  server.listen(PORT, HOST, () => {
    const url = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
    log('info', `Prolink Lights ready at ${url}`);
    console.log(`\n  Prolink Lights  →  ${url}\n`);
    if (process.env.OPEN_BROWSER !== '0' && process.env.OPEN_BROWSER === '1') {
      const { spawn } = require('child_process');
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
      const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
      const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
      child.unref();
    }
  });
})();

async function shutdown() {
  try { simulator.stop(); } catch { /* ignore */ }
  if (tickTimer) clearTimeout(tickTimer);
  try { govee.stop(); } catch { /* ignore */ }
  try { await nanoleaf.disableStreaming(true); } catch { /* ignore */ }
  try { await prolink?.stop(); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
