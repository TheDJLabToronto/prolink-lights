/* global WebSocket */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const THEMES = {
  auto: { name: 'Auto', colors: ['#35f5d0', '#9b5de5', '#ff4d8d', '#ffb703'] },
  aurora: { name: 'Aurora', colors: ['#00f5d4', '#00bbf9', '#9b5de5', '#f15bb5'] },
  solar: { name: 'Solar', colors: ['#ffb703', '#fb8500', '#ff4d6d', '#8338ec'] },
  glacier: { name: 'Glacier', colors: ['#e0fbfc', '#98c1d9', '#3d5a80', '#00b4d8'] },
  ultraviolet: { name: 'Ultra', colors: ['#7b2cbf', '#c77dff', '#ff4d6d', '#3a0ca3'] },
  ember: { name: 'Ember', colors: ['#ff6d00', '#ff9500', '#ff3d00', '#6a040f'] },
  prism: { name: 'Prism', colors: ['#00f5d4', '#fee440', '#ff006e', '#8338ec', '#3a86ff'] },
  acid: { name: 'Acid', colors: ['#adff00', '#00ffc8', '#00e5ff', '#ff00e5'] },
  noir: { name: 'Noir', colors: ['#f8f9fa', '#adb5bd', '#495057', '#dee2e6'] },
};

const PAD_LETTERS = 'ABCDEFGH';
const PLAY_STATE_LABEL = {
  0: 'EMPTY', 2: 'LOADING', 3: 'PLAYING', 4: 'LOOPING', 5: 'PAUSED', 6: 'CUED',
  7: 'CUE PLAY', 8: 'PLATTER HELD', 9: 'SEARCH', 14: 'SPUN DOWN', 17: 'ENDED',
};
const PHRASE_COLORS = {
  Intro: 'rgba(53, 245, 208, 0.13)',
  Up: 'rgba(155, 93, 229, 0.16)',
  Chorus: 'rgba(255, 77, 141, 0.15)',
  Down: 'rgba(90, 120, 255, 0.12)',
  Bridge: 'rgba(120, 130, 220, 0.13)',
  Outro: 'rgba(255, 183, 3, 0.13)',
  Verse: 'rgba(110, 170, 255, 0.09)',
  Unknown: 'rgba(255,255,255,0.05)',
  Track: 'rgba(255,255,255,0.03)',
};

let ws = null;
let S = null;
let mode = 'live';
let frame = null;
let decks = [];
let track = null;
let nanoleaf = {};
let govee = {};
let goveeDeviceSig = '';
let simulator = {};
let layout = null;
let settings = {};
let logs = [];
let foundLights = [];
let libraryTracks = null;
let libraryLoadError = '';
let libraryLoading = false;
let events = [];
let deckSignature = '';
let cueLookup = new Map();
let cueHitTimers = new Map();
let cueHitUntil = new Map();
let hitPulseUntil = new Map();
let showTimer = null;
let showPending = {};
let waveformRaf = null;
let waveformDirty = true;

/* ------------------------------------------------------------------ utils */
function clamp(v, a = 0, b = 1) { return Math.max(a, Math.min(b, v)); }
function fmtTime(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function fmtBpm(bpm) {
  if (!bpm) return '—';
  const n = Number(bpm);
  return Math.abs(n - Math.round(n)) < 0.005 ? String(Math.round(n)) : n.toFixed(2);
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function rgbCss(c, alpha = 1) {
  if (!c) return `rgba(0,0,0,${alpha})`;
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})`;
}
function beatToMs(grid, beat) {
  if (!Array.isArray(grid) || !grid.length) return null;
  const idx = Math.round(beat) - 1;
  if (idx >= 0 && idx < grid.length) return grid[idx].offset;
  const first = grid[0], last = grid[grid.length - 1];
  if (beat < 1) return Math.max(0, first.offset + (beat - 1) * 60000 / first.bpm);
  return last.offset + (beat - grid.length) * 60000 / last.bpm;
}
function fitCanvas(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: r.width, h: r.height };
}

async function post(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok || data.ok === false) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}
async function getJson(path) {
  const res = await fetch(path);
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}
function toast(message, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}
async function runButton(btn, fn, busyLabel) {
  if (!btn || btn.dataset.busy === '1') return;
  const old = btn.textContent;
  btn.dataset.busy = '1'; btn.disabled = true;
  if (busyLabel) btn.textContent = busyLabel;
  try { await fn(); } catch (err) { toast(err.message, 'error'); }
  finally {
    btn.dataset.busy = '0'; btn.disabled = false;
    if (busyLabel && old) btn.textContent = old;
  }
}

/* ------------------------------------------------------------------- WebSocket */
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => { setProlineChip('connected'); };
  ws.onclose = () => { setTimeout(connectWs, 1200); };
  ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'snapshot') applySnapshot(msg);
    else if (msg.type === 'frame') applyFrame(msg);
    else if (msg.type === 'track') applyTrackMessage(msg);
    else if (msg.type === 'event') applyEvent(msg);
    else if (msg.type === 'log') applyLog(msg.log);
    else if (msg.type === 'layout') { layout = msg.layout; drawPreview(); }
  };
}
function setProlineChip(kind) {
  const el = $('#chip-prolink');
  if (!el) return;
  if (kind === 'connected') { el.classList.remove('bad'); el.classList.add('ok'); }
  else if (kind === 'bad') { el.classList.add('bad'); el.classList.remove('ok'); }
  else { el.classList.remove('bad', 'ok'); }
}

/* ------------------------------------------------------------------- messages */
function applySnapshot(msg) {
  S = msg;
  mode = msg.mode;
  frame = msg.frame;
  decks = msg.decks || [];
  track = msg.track || null;
  layout = msg.layout;
  nanoleaf = msg.nanoleaf || {};
  govee = msg.govee || {};
  simulator = msg.simulator || {};
  settings = msg.settings || {};
  logs = msg.logs || [];
  if (!Array.isArray(foundLights) || !foundLights.length) foundLights = [];
  deckSignature = '';
  cueLookup = new Map();
  if (track?.cues) for (const c of track.cues) if (c.pad !== null && c.pad !== undefined) cueLookup.set(c.pad, c);
  renderMode();
  renderSettings();
  renderConnections();
  renderGovee();
  renderNowStatic();
  renderCuePads();
  renderDecks();
  renderSimulator();
  renderLogs();
  drawWaveform();
  drawPreview();
  renderNowLive();
}
function applyFrame(msg) {
  frame = msg.frame;
  decks = msg.decks || decks;
  nanoleaf = msg.nanoleaf || nanoleaf;
  govee = msg.govee || govee;
  simulator = msg.simulator || simulator;
  setProlineChipFromDevices();
  updateChips();
  renderNowLive();
  renderDecks();
  renderSimulator();
  renderNanoleafStatus();
  renderGovee();
  drawPreview();
  waveformDirty = true;
}
function applyTrackMessage(msg) {
  track = msg.track || null;
  cueLookup = new Map();
  if (track?.cues) for (const c of track.cues) if (c.pad !== null && c.pad !== undefined) cueLookup.set(c.pad, c);
  renderNowStatic();
  renderCuePads();
  drawWaveform();
}
function applyEvent({ event, label }) {
  if (!event) return;
  events.push({ at: event.at || Date.now(), label: label || event.type });
  if (events.length > 40) events.shift();
  $('#event-ticker').innerHTML = `<b>${escapeHtml(label || event.type)}</b> <span style="color:var(--dim)">· ${new Date(event.at || Date.now()).toLocaleTimeString()}</span>`;
  const nowCard = $('#now-card');
  if (event.type === 'cue') {
    markCueHit(event.cue?.pad);
    nowCard.classList.add('cue-hit');
    setTimeout(() => nowCard.classList.remove('cue-hit'), 430);
  }
  if (event.type === 'spinStart') $('#np-spin')?.classList.add('on');
  if (event.type === 'spinEnd') setTimeout(() => renderNowLive(), 80);
}
function applyLog(entry) {
  logs.push(entry);
  if (logs.length > 400) logs.shift();
  appendLogLine(entry);
}

/* ------------------------------------------------------------------- rendering */
function renderMode() {
  $$('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  const m = $('#np-mode');
  m.textContent = mode === 'sim' ? 'SIMULATOR' : 'LIVE';
  m.classList.toggle('sim', mode === 'sim');
  $('.wave-wrap')?.classList.toggle('sim', mode === 'sim');
  $('#cue-help').textContent = mode === 'sim'
    ? (track?.demoCues ? 'Demo cues generated from phrase analysis — click to rehearse' : 'Click a pad to trigger it in the simulator')
    : 'Pads light up when your CDJ hot cues jump the playhead';
  $('#sim-state').textContent = simulator?.loaded ? (simulator.playing ? 'playing' : 'loaded') : 'idle';
  updateChips();
}
function updateChips() {
  const pl = S?.prolink || {};
  const pchip = $('#chip-prolink');
  pchip.classList.toggle('ok', !!pl.connected);
  pchip.classList.toggle('bad', !pl.connected && !!pl.error);
  pchip.querySelector('b').textContent = pl.connected ? 'online' : (S?.prolink?.connecting ? 'connecting' : 'offline');
  const nchip = $('#chip-nanoleaf');
  const nl = nanoleaf || {};
  nchip.classList.toggle('ok', !!nl.connected && !!nl.streaming);
  nchip.classList.toggle('warn', !!nl.connected && !nl.streaming);
  nchip.classList.toggle('bad', !nl.connected && !!nl.error);
  nchip.querySelector('b').textContent = nl.connected ? (nl.streaming ? 'streaming' : 'ready') : (nl.paired ? 'offline' : 'unpaired');
  setProlineChipFromDevices();
}
function setProlineChipFromDevices() {
  const pl = S?.prolink;
  if (!pl) return;
  // While connected, snapshot is authoritative; this guards against a stale chip
  // if a reconnect happened after the last snapshot.
  const chip = $('#chip-prolink');
  if (pl.connected) { chip.classList.add('ok'); chip.classList.remove('bad'); }
}

function renderNowStatic() {
  $('#np-title').textContent = track?.title || (frame?.active?.title) || (mode === 'sim' ? 'Simulator ready' : 'Waiting for a deck');
  $('#np-artist').textContent = track
    ? (track.artist || 'Unknown artist')
    : (mode === 'sim' ? 'Choose a track from USB to rehearse the show.' : 'Load a track on a CDJ, or open the simulator.');
  const empty = $('#wave-empty');
  if (empty) empty.style.display = track ? 'none' : 'flex';
  const wrap = $('.wave-wrap');
  wrap?.classList.toggle('sim', mode === 'sim' && !!track);
  const eyebrow = $('#np-eyebrow');
  eyebrow.textContent = `NOW PLAYING · ${mode === 'sim' ? 'SIMULATOR' : 'PRO DJ LINK'}`;
  $('#cue-help').textContent = mode === 'sim'
    ? (track?.demoCues ? 'Demo cues generated from phrase analysis — click to rehearse' : 'Click a pad to trigger it in the simulator')
    : 'Pads light up when your CDJ hot cues jump the playhead';
  renderCuePads();
}
function renderNowLive() {
  const active = frame?.active;
  const state = $('#np-state');
  let label = 'STANDBY';
  let cls = '';
  if (active) {
    if (active.spin) { label = 'SPIN BACK'; cls = 'playing'; }
    else if (active.scrub) { label = 'SEARCHING'; cls = 'playing'; }
    else if (active.playState === 4) { label = 'LOOPING'; cls = 'playing'; }
    else if (active.isPlaying) { label = 'PLAYING'; cls = 'playing'; }
    else if (active.playState === 5 || active.playState === 6 || active.playState === 8) { label = PLAY_STATE_LABEL[active.playState]; cls = 'cued'; }
    else label = PLAY_STATE_LABEL[active.playState] || 'LOADED';
  }
  state.textContent = label;
  state.classList.toggle('playing', cls === 'playing');
  state.classList.toggle('cued', cls === 'cued');

  const phrase = active?.phrase || '—';
  const pb = $('#np-phrase'); pb.textContent = phrase === 'Track' ? 'NO PHRASE DATA' : phrase.toUpperCase();
  pb.classList.toggle('chorus', phrase === 'Chorus' || phrase === 'Up');
  $('#np-phrase2').textContent = phrase;
  const lookEl = $('#np-look');
  if (lookEl) lookEl.textContent = active?.look ? `LOOK · ${active.look.toUpperCase()}` : 'LOOK · —';

  $('#np-bpm').textContent = fmtBpm(active?.bpm || track?.bpm);
  $('#np-time').textContent = fmtTime(active?.positionMs || 0);
  $('#np-duration').textContent = `/ ${fmtTime(active?.durationMs || track?.durationMs || 0)}`;
  $('#np-beat').textContent = active && active.beat ? `${active.beatInBar}/4 · ${active.beat}` : '—';
  const energy = active?.energy ?? 0;
  $('#energy-bar').style.width = `${Math.round(clamp(energy) * 100)}%`;

  $('#np-spin').classList.toggle('on', !!active?.spin);
  $('#np-loop').classList.toggle('on', !!active?.loop);
  $('#np-loop').textContent = active?.loopValue ? `LOOP ${active.loopValue}` : 'LOOP';
  $('#np-master').classList.toggle('on', !!active?.isMaster);
  $('.effect-badge.spin')?.classList.toggle('on', !!active?.spin);
  $('#now-card').classList.toggle('spin', !!active?.spin);
  $('#now-card').dataset.state = active?.playState ?? '';

  const nl = nanoleaf || {};
  $('#nl-dot').classList.toggle('ok', !!nl.connected && !!nl.streaming);
  $('#nl-dot').classList.toggle('warn', !!nl.connected && !nl.streaming);
  $('#preview-caption').textContent = previewCaption(nl);
  $('#preview-source').textContent = layout?.demo === false ? 'ACTUAL LAYOUT' : 'DEMO LAYOUT';

  const title = active?.title || track?.title;
  const artist = active?.artist || track?.artist;
  if (title && $('#np-title').textContent !== title) $('#np-title').textContent = title;
  if (artist && $('#np-artist').textContent !== artist) $('#np-artist').textContent = artist;
  renderSimulator();
}
function renderCuePads() {
  const host = $('#cue-pads');
  const cues = new Map();
  for (const c of track?.cues || []) if (c.pad !== null && c.pad !== undefined && c.pad < 8) cues.set(c.pad, c);
  let html = '';
  for (let i = 0; i < 8; i++) {
    const c = cues.get(i);
    const color = c?.color || '#4a526b';
    const hit = cueHitUntil.has(i) && cueHitUntil.get(i) > Date.now();
    if (c) {
      html += `<button class="cue-pad${hit ? ' hit' : ''}" data-pad="${i}" style="--pad-color:${escapeHtml(color)}" title="${escapeHtml(c.name || '')}">
        <span class="pad-letter">${PAD_LETTERS[i]}</span>
        <span class="pad-time">${fmtTime(c.time)}</span>
        <span class="pad-name">${escapeHtml(c.name || (c.type === 'loop' ? 'Loop' : 'Cue'))}</span>
      </button>`;
    } else {
      html += `<button class="cue-pad empty" data-pad="${i}" disabled style="--pad-color:#4a526b">
        <span class="pad-letter">${PAD_LETTERS[i]}</span>
        <span class="pad-time">—</span>
        <span class="pad-name">no cue</span>
      </button>`;
    }
  }
  host.innerHTML = html;
  // Pads are clickable only while the simulator is driving the show.
  const disable = mode !== 'sim' || !simulator.loaded;
  host.querySelectorAll('.cue-pad').forEach((b) => {
    if (disable || b.classList.contains('empty')) b.disabled = true;
    else b.disabled = false;
  });
}
function markCueHit(pad) {
  if (pad === null || pad === undefined || pad < 0 || pad > 7) return;
  const btn = $(`#cue-pads .cue-pad[data-pad="${pad}"]`);
  if (!btn) return;
  cueHitUntil.set(pad, Date.now() + 850);
  hitPulseUntil.set(pad, Date.now() + 80);
  btn.classList.remove('hit');
  // Restart the animation.
  void btn.offsetWidth;
  btn.classList.add('hit');
  clearTimeout(cueHitTimers.get(pad));
  cueHitTimers.set(pad, setTimeout(() => { btn.classList.remove('hit'); cueHitUntil.delete(pad); }, 850));
}
function renderDecks() {
  const host = $('#deck-list');
  const sig = decks.map((d) => [d.id, d.name, d.loaded, d.focused, d.playState, d.isPlaying, d.isOnAir, d.isMaster, d.track?.title, d.bpm, d.spin, d.loop].join('|')).join(';') + `|${mode}`;
  if (sig === deckSignature) return;
  deckSignature = sig;
  if (!decks.length) {
    host.innerHTML = `<div class="empty-state">${mode === 'sim' ? 'The simulator is in focus. Choose a track on the left.' : 'Waiting for CDJs on the link…'}</div>`;
    return;
  }
  host.innerHTML = decks.map((d) => {
    const focused = frame?.active?.deckId === d.id;
    const cls = ['deck-card', d.isPlaying ? 'playing' : '', focused ? 'focused' : ''].join(' ');
    const st = d.track
      ? `${d.isOnAir ? 'ON AIR · ' : ''}${d.isMaster ? 'MASTER · ' : ''}${fmtBpm(d.bpm)} BPM`
      : 'no track';
    const title = d.track?.title || '—';
    const artist = d.track?.artist || '';
    return `<div class="${cls}" data-deck="${d.id}">
      <div class="deck-head">
        <span class="deck-name">${escapeHtml(d.name)}</span>
        <span class="deck-state">${escapeHtml(PLAY_STATE_LABEL[d.playState] || '—')}</span>
      </div>
      <div class="deck-title">${escapeHtml(title)}</div>
      <div class="deck-artist">${escapeHtml(artist)}</div>
      <div class="deck-meta"><span>${escapeHtml(st)}</span></div>
    </div>`;
  }).join('');
}
function renderGovee() {
  const goveeStatus = $('#govee-status');
  const goveeRoot = $('#govee-devices');
  if (goveeRoot) {
    const devices = govee?.devices || [];
    const signature = devices.map((d) => `${d.ip}:${d.on ? 1 : 0}:${d.effect}:${d.zoneMode}:${d.tubeFx}:${d.zonePattern}:${d.segments}:${d.name}`).join('|');
    if (signature !== goveeDeviceSig) {
      goveeDeviceSig = signature;
      goveeRoot.innerHTML = devices.map((d) => {
        const zones = Number(d.segments) || 0;
        const liveFx = (d.zonePattern || '').toUpperCase();
        const fxMode = d.zoneMode === 'fixed' ? 'FIXED' : d.tubeFx === 'auto' ? 'AUTO' : d.tubeFx === 'look' ? 'LOOK' : (d.tubeFx || '').toUpperCase();
        const mode = zones && d.zoneMode !== 'off'
          ? `${fxMode} · ${zones} zones${liveFx ? ` · ${liveFx}` : ''}`
          : (d.effect || '');
        return `
        <div class="govee-device">
          <span class="gd-main"><b>${escapeHtml(d.name)}</b> · ${escapeHtml(d.ip)} · ${escapeHtml(mode)}</span>
          <span class="gd-state ${d.on ? 'on' : ''}">${d.on ? 'ON' : 'idle'}</span>
          <button class="gd-remove" data-remove-ip="${escapeHtml(d.ip)}" title="Remove Govee light">✕</button>
        </div>`;
      }).join('');
    }
    if (goveeStatus) {
      if (!devices.length) {
        goveeStatus.textContent = govee?.discovery?.error
          ? `No Govee lights configured. ${govee.discovery.error}`
          : 'No Govee lights configured. Enable LAN Control in Govee Home, then press FIND.';
      } else {
        const count = devices.length;
        const on = devices.filter((d) => d.on).length;
        goveeStatus.textContent = `${count} Govee light${count === 1 ? '' : 's'} configured · ${on} on${govee?.discovery?.active ? ' · scanning…' : ''}`;
      }
    }
  }

  const cloudEl = $('#govee-cloud-status');
  if (cloudEl) {
    const cloud = govee?.cloud || {};
    const keyInput = $('#govee-api-key');
    if (keyInput && document.activeElement !== keyInput) {
      keyInput.placeholder = cloud.configured ? 'Govee API key configured' : 'Govee API key';
    }
    const map = cloud.map;
    if (!cloud.configured) {
      cloudEl.textContent = 'No cloud API key configured; cloud-assisted find is unavailable.';
    } else if (map) {
      const lan = new Map((devices || []).map((d) => [d.ip, d]));
      const cloudOnly = (cloud.devices || []).filter((d) => d.online && !d.lan).map((d) => d.name).filter(Boolean);
      cloudEl.textContent = `Cloud sees ${map.total} light${map.total === 1 ? '' : 's'} · LAN answered for ${map.mapped}.`
        + (cloudOnly.length ? ` Not LAN-enabled/reachable yet: ${cloudOnly.join(', ')}.` : '');
    } else {
      const cloudCount = (cloud.devices || []).filter((d) => d.online).length;
      cloudEl.textContent = cloudCount
        ? `Cloud key configured. ${cloudCount} online Govee light${cloudCount === 1 ? '' : 's'} seen; press FIND VIA CLOUD to locate LAN IPs.`
        : 'Cloud key configured — press FIND VIA CLOUD (pauses are recommended).';
    }
  }
}

function renderSimulator() {
  const sim = simulator || {};
  $('#sim-state').textContent = sim.loaded ? (sim.spinning ? 'spin back' : sim.playing ? 'playing' : 'loaded') : 'idle';
  const btn = $('#sim-play');
  btn.textContent = sim.playing ? '❚❚' : '▶';
  btn.disabled = !sim.loaded;
  $('#sim-spin').disabled = !sim.loaded;
  $('#sim-loop').disabled = !sim.loaded;
  $('#sim-drop').disabled = !sim.loaded;
  $('#sim-loop').classList.toggle('primary', !!sim.loop?.active);
  $('#sim-track').innerHTML = sim.loaded
    ? `<b>${escapeHtml(sim.track?.title || '')}</b> · ${escapeHtml(sim.track?.artist || '')}`
    : 'No simulator track loaded.';
  const cueDisable = mode !== 'sim' || !sim.loaded;
  $$('#cue-pads .cue-pad').forEach((b) => {
    if (b.classList.contains('empty')) b.disabled = true;
    else b.disabled = cueDisable;
  });
}

/* ------------------------------------------------------------------ settings */
function renderSettings() {
  const grid = $('#theme-grid');
  if (!grid.childElementCount) {
    grid.innerHTML = Object.entries(THEMES).map(([key, t]) => `
      <button class="theme-btn" data-theme="${key}" title="${t.name}">
        <span class="theme-swatch">${t.colors.map((c) => `<i style="background:${c}"></i>`).join('')}</span>
        <span class="theme-name">${escapeHtml(t.name)}</span>
      </button>`).join('');
  }
  grid.querySelectorAll('.theme-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === settings.theme));
  const setRange = (sel, val, out, fmt) => {
    const el = $(sel);
    if (document.activeElement !== el) el.value = val;
    $(out).textContent = fmt(val);
  };
  setRange('#brightness', Math.round((settings.brightness ?? 0.82) * 100), '#brightness-val', (v) => `${v}%`);
  setRange('#intensity', Math.round((settings.intensity ?? 0.7) * 100), '#intensity-val', (v) => `${v}%`);
  setRange('#motion', Math.round((settings.motion ?? 1) * 100), '#motion-val', (v) => `${Number(v) / 100}×`);
  $('#punch-btn').classList.toggle('on', !!settings.punch);
  $('#blackout-btn').classList.toggle('active', !!settings.blackout);
}
function sendShow(patch) {
  showPending = { ...showPending, ...patch };
  clearTimeout(showTimer);
  showTimer = setTimeout(async () => {
    const body = showPending; showPending = {};
    try { const r = await post('/api/show', body); if (r.settings) settings = { ...settings, ...r.settings }; }
    catch (err) { toast(err.message, 'error'); }
  }, 60);
}
function previewCaption(nl) {
  const cs = nl.controllers || [];
  if (nl.connected) {
    const conn = cs.filter((c) => c.connected).length || 1;
    const stream = cs.filter((c) => c.streaming).length;
    if (nl.streaming) return `${conn} controller${conn === 1 ? '' : 's'} · ${nl.panelCount} light panels · ${stream} streaming`;
    return `${conn} controller${conn === 1 ? '' : 's'} · ${nl.panelCount} light panels · streaming off`;
  }
  return nl.error ? 'Nanoleaf unavailable — see Connections.' : 'No Nanoleaf connected — showing demo panels.';
}
function nanoleafSummary(nl) {
  const cs = nl.controllers || [];
  if (nl.connected || cs.length) {
    const conn = cs.filter((c) => c.connected).length;
    const stream = cs.filter((c) => c.streaming).length;
    return `<b>${conn}/${cs.length} controller${cs.length === 1 ? '' : 's'}</b> · ${nl.panelCount} light panels · ${stream} streaming${nl.connected ? '' : ' · offline'}`;
  }
  return nl.paired ? 'Paired, but the controller is not reachable right now.' : 'Not paired. Hold a controller power button for 5–7s, then pair.';
}
function renderControllerList(nl) {
  const host = $('#nl-controllers');
  if (!host) return;
  const cs = nl.controllers || [];
  host.innerHTML = cs.map((c) => {
    const dot = c.connected ? (c.streaming ? 'ok' : 'warn') : '';
    const bits = c.connected ? `${c.panelCount} panels${c.model ? ' · ' + c.model : ''}${c.extVersion ? ' · ' + c.extVersion : ''}` : 'offline';
    return `<div class="controller-item"><span class="ci-main"><i class="ci-dot ${dot}"></i>${escapeHtml(c.name || c.ip)} · ${escapeHtml(c.ip)} · ${bits}</span><button class="mini-btn ci-remove" data-remove-ip="${escapeHtml(c.ip)}">REMOVE</button></div>`;
  }).join('');
}
function renderConnections() {
  const nl = nanoleaf || {};
  $('#nl-status').innerHTML = nanoleafSummary(nl);
  renderControllerList(nl);
  $('#nl-error').textContent = nl.error || '';
  const ipInput = $('#nl-ip');
  if (document.activeElement !== ipInput && !ipInput.value) ipInput.value = nl.ip || '';
  const streamBtn = $('#nl-stream');
  streamBtn.textContent = nl.streaming ? 'STOP STREAM' : 'START STREAM';
  streamBtn.classList.toggle('off', !nl.connected && !nl.paired);
  renderFoundLights();
  const pl = S?.prolink || {};
  const pstatus = $('#prolink-status');
  if (pl.connected) {
    pstatus.innerHTML = `Online on <b>${escapeHtml(pl.interface || '')}</b> · ${escapeHtml(pl.address || '')}${pl.devices?.length ? ` · ${pl.devices.length} device${pl.devices.length === 1 ? '' : 's'}` : ' · waiting for players'}`;
  } else if (pl.connecting) pstatus.textContent = 'Joining the link…';
  else pstatus.innerHTML = pl.error ? `<span style="color:var(--danger)">${escapeHtml(pl.error)}</span>` : 'Offline.';
  $('#prolink-error').textContent = pl.error || '';
  $('#prolink-devices').innerHTML = (pl.devices || []).map((d) => `<div class="device-item"><span>${escapeHtml(d.name)}</span><span>#${d.id} · ${escapeHtml(d.ip || '')}</span></div>`).join('');
  const sel = $('#vcdj-id');
  if (document.activeElement !== sel) sel.value = String(pl.vcdjId || 5);
  const ifaceSel = $('#prolink-interface');
  if (ifaceSel) {
    const options = S?.interfaces || [];
    const sig = options.map((i) => `${i.name}:${i.address}`).join('|') + `|${pl.interface || ''}`;
    if (ifaceSel.dataset.sig !== sig) {
      ifaceSel.dataset.sig = sig;
      const current = pl.interface || options[0]?.name || '';
      ifaceSel.innerHTML = options.length
        ? options.map((i) => `<option value="${escapeHtml(i.name)}">${escapeHtml(i.name)} · ${escapeHtml(i.address)}${i.cidr ? ' · ' + escapeHtml(i.cidr) : ''}</option>`).join('')
        : '<option value="">No IPv4 interface</option>';
      ifaceSel.value = current;
    }
  }
}
function renderFoundLights() {
  const host = $('#nl-found');
  if (!foundLights.length) { host.innerHTML = ''; return; }
  host.innerHTML = foundLights.map((f) => `<button class="found-item" data-ip="${escapeHtml(f.ip)}">${escapeHtml(f.ip)} <span style="color:var(--dim)">· ${escapeHtml(f.source || 'found')}</span></button>`).join('');
}
function renderNanoleafStatus() {
  const nl = nanoleaf || {};
  $('#nl-status').innerHTML = nanoleafSummary(nl);
  renderControllerList(nl);
  $('#nl-error').textContent = nl.error || '';
  $('#nl-stream').textContent = nl.streaming ? 'STOP STREAM' : 'START STREAM';
  $('#nl-stream').classList.toggle('off', !nl.connected && !nl.paired);
  $('#preview-caption').textContent = previewCaption(nl);
  $('#nl-dot').classList.toggle('ok', !!nl.connected && !!nl.streaming);
  $('#nl-dot').classList.toggle('warn', !!nl.connected && !nl.streaming);
  $('#preview-source').textContent = layout?.demo === false ? 'ACTUAL LAYOUT' : 'DEMO LAYOUT';
  updateChips();
}
function renderLogs() {
  const host = $('#log-lines');
  host.innerHTML = logs.slice(-120).map(logLineHtml).join('');
  $('#log-count').textContent = String(logs.length);
  host.scrollTop = host.scrollHeight;
}
function logLineHtml(entry) {
  return `<div class="log-line ${entry.level === 'warn' || entry.level === 'error' ? entry.level : ''}"><span>${new Date(entry.at).toLocaleTimeString()}</span>${escapeHtml(entry.text)}</div>`;
}
function appendLogLine(entry) {
  const host = $('#log-lines');
  host.insertAdjacentHTML('beforeend', logLineHtml(entry));
  if (host.children.length > 140) host.removeChild(host.firstElementChild);
  $('#log-count').textContent = String(logs.length);
  host.scrollTop = host.scrollHeight;
}

/* ------------------------------------------------------------------ canvases */
function drawWaveform() {
  waveformDirty = false;
  const canvas = $('#waveform');
  if (!canvas) return;
  const fit = fitCanvas(canvas);
  if (!fit) return;
  const { ctx, w, h } = fit;
  ctx.clearRect(0, 0, w, h);
  if (!track) { return; }
  const duration = Math.max(1, track.durationMs || 1);
  const grid = track.beatGrid || [];
  const phrases = track.structure?.phrases || [];
  // phrase background
  const bounds = [];
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i];
    const start = beatToMs(grid, p.beat);
    if (start === null) continue;
    const next = phrases[i + 1] ? beatToMs(grid, phrases[i + 1].beat) : null;
    const end = next ?? duration;
    if (start >= duration || end <= 0) continue;
    bounds.push({ ...p, start: Math.max(0, start), end: Math.min(duration, end) });
  }
  for (const p of bounds) {
    const x = (p.start / duration) * w, width = Math.max(1, ((p.end - p.start) / duration) * w);
    ctx.fillStyle = PHRASE_COLORS[p.type] || PHRASE_COLORS.Unknown;
    ctx.fillRect(x, 0, width, h);
    ctx.fillStyle = 'rgba(255,255,255,0.36)';
    ctx.font = '600 9px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    if (width > 55) ctx.fillText(p.type.toUpperCase(), x + 7, 8);
  }
  // waveform
  const wave = track.waveform || [];
  const mid = h * 0.55;
  const amp = h * 0.34;
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#35f5d0');
  grad.addColorStop(0.45, '#9b5de5');
  grad.addColorStop(0.75, '#ff4d8d');
  grad.addColorStop(1, '#ffb703');
  ctx.fillStyle = grad;
  ctx.globalAlpha = 0.9;
  if (wave.length) {
    ctx.beginPath();
    const step = w / wave.length;
    ctx.moveTo(0, mid - Math.max(1, wave[0] * amp));
    for (let i = 1; i < wave.length; i++) ctx.lineTo(i * step, mid - Math.pow(wave[i], 0.75) * amp);
    for (let i = wave.length - 1; i >= 0; i--) ctx.lineTo(i * step, mid + Math.pow(wave[i], 0.75) * amp * 0.62);
    ctx.closePath();
    ctx.fill();
    // brighter center line
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < wave.length; i++) {
      const y = mid - Math.pow(wave[i], 0.75) * amp;
      if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(i * step, y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // cues
  for (const c of track.cues || []) {
    if (c.pad === null || c.pad === undefined) continue;
    const x = (c.time / duration) * w;
    if (x < 0 || x > w) continue;
    ctx.save();
    ctx.strokeStyle = c.color || '#fff';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = c.color || '#fff';
    ctx.shadowBlur = 8;
    ctx.globalAlpha = 0.95;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    ctx.shadowBlur = 0;
    const text = c.letter || '•';
    ctx.fillStyle = c.color || '#fff';
    const tw = 17;
    ctx.beginPath();
    ctx.roundRect(Math.min(w - tw - 2, Math.max(2, x - tw / 2)), 6, tw, 17, 4);
    ctx.fill();
    ctx.fillStyle = '#05070d';
    ctx.font = '700 10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, Math.min(w - tw / 2 - 2, Math.max(tw / 2 + 2, x)), 15);
    ctx.restore();
  }
  // playhead
  const pos = frame?.active?.positionMs || 0;
  const px = clamp(pos / duration, 0, 1) * w;
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.shadowColor = '#35f5d0';
  ctx.shadowBlur = 10;
  ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(px - 4, 0); ctx.lineTo(px + 4, 0); ctx.lineTo(px, 7); ctx.closePath(); ctx.fill();
  ctx.restore();
  // subtle bottom fade
  const fade = ctx.createLinearGradient(0, h - 24, 0, h);
  fade.addColorStop(0, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = fade; ctx.fillRect(0, h - 24, w, 24);
}
function drawPreview() {
  const canvas = $('#preview');
  if (!canvas) return;
  const fit = fitCanvas(canvas);
  if (!fit) return;
  const { ctx, w, h } = fit;
  ctx.clearRect(0, 0, w, h);
  const panels = layout?.panels || [];
  if (!panels.length) return;
  const colors = new Map();
  for (const p of frame?.panels || []) colors.set(p.id, p.color);
  const cx = w / 2, cy = h / 2;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of panels) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const spanX = Math.max(0.2, maxX - minX), spanY = Math.max(0.2, maxY - minY);
  const scale = Math.min((w * 0.7) / spanX, (h * 0.7) / spanY, 500);
  const points = panels.map((p) => ({ ...p, px: cx + (p.x - (minX + maxX) / 2) * scale, py: cy + (p.y - (minY + maxY) / 2) * scale }));
  let minDist = Infinity;
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
    const d = Math.hypot(points[i].px - points[j].px, points[i].py - points[j].py);
    if (d > 1) minDist = Math.min(minDist, d);
  }
  if (!Number.isFinite(minDist)) minDist = Math.min(w, h) * 0.4;
  const radius = clamp(minDist * 0.31, 5, 30);
  // ambient background glow from average color
  let ar = 0, ag = 0, ab = 0, cnt = 0;
  for (const p of points) { const c = colors.get(p.id) || [0,0,0]; ar += c[0]; ag += c[1]; ab += c[2]; cnt++; }
  if (cnt) {
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(w, h) * 0.62);
    glow.addColorStop(0, `rgba(${Math.round(ar / cnt)}, ${Math.round(ag / cnt)}, ${Math.round(ab / cnt)}, 0.18)`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
  }
  const shapeOf = (p) => {
    const t = Number(p.shapeType);
    if (t === 0 || t === 8 || t === 9) return { sides: 3, offset: 0 };
    if (t === 2 || t === 6) return { sides: 4, offset: Math.PI / 4 };
    return { sides: 6, offset: Math.PI / 6 };
  };
  for (const p of points) {
    const c = colors.get(p.id) || [0, 0, 0];
    const shape = shapeOf(p);
    const rot = (Number(p.orientation) || 0) * Math.PI / 180;
    ctx.save();
    ctx.shadowColor = `rgba(${c[0]}, ${c[1]}, ${c[2]}, 0.85)`;
    ctx.shadowBlur = Math.max(8, radius * 1.9);
    ctx.fillStyle = `rgba(${c[0]}, ${c[1]}, ${c[2]}, 1)`;
    ctx.beginPath();
    for (let k = 0; k < shape.sides; k++) {
      const a = (Math.PI * 2 / shape.sides) * k + shape.offset + rot;
      const x = p.px + Math.cos(a) * radius;
      const y = p.py + Math.sin(a) * radius;
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    const highlight = ctx.createRadialGradient(p.px - radius * 0.3, p.py - radius * 0.35, 0, p.px, p.py, radius);
    highlight.addColorStop(0, 'rgba(255,255,255,0.28)');
    highlight.addColorStop(0.7, 'rgba(255,255,255,0)');
    ctx.fillStyle = highlight;
    ctx.beginPath(); ctx.arc(p.px, p.py, radius * 0.8, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  const ctrls = layout?.controllers || [];
  if (ctrls.length > 1) {
    ctx.save();
    ctx.font = '10px "Avenir Next", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    for (const c of ctrls) {
      const group = points.filter((p) => p.controllerIndex === c.index);
      if (!group.length) continue;
      const gx = group.reduce((n, p) => n + p.px, 0) / group.length;
      const top = Math.min(...group.map((p) => p.py)) - radius - 7;
      ctx.fillText(c.name || c.ip, gx, Math.max(10, top));
    }
    ctx.restore();
  }
}

/* ------------------------------------------------------------------ library */
async function openLibraryDialog() {
  const dialog = $('#library-dialog');
  if (!dialog.open) dialog.showModal();
  $('#library-error').textContent = '';
  $('#library-search').value = '';
  if (!S?.library?.open) {
    // Access the USB drive only when the simulator actually needs it. On a
    // The web UI runs the library worker separately from the light loop.
    await rescanLibrary(true);
    if (!libraryTracks || !libraryTracks.length) {
      $('#library-error').textContent = 'No Rekordbox USB library is open. Mount the stick and press RESCAN USB.';
    }
  } else {
    await loadLibraryTracks();
  }
  setTimeout(() => $('#library-search').focus(), 50);
}
async function loadLibraryTracks(force = false) {
  if (libraryLoading) return;
  if (libraryTracks && !force) { renderLibrary(); return; }
  libraryLoading = true;
  $('#library-error').textContent = '';
  $('#library-meta').textContent = 'reading…';
  try {
    const data = await getJson('/api/library/tracks');
    libraryTracks = data.tracks || [];
    libraryLoadError = '';
    if (!libraryTracks.length) {
      $('#library-error').textContent = data.error || 'No Rekordbox USB library is open. Mount the stick and press Rescan.';
    }
  } catch (err) {
    libraryTracks = [];
    $('#library-error').textContent = err.message;
  }
  libraryLoading = false;
  renderLibrary();
}
function renderLibrary() {
  if (!libraryTracks) return;
  const q = ($('#library-search').value || '').trim().toLowerCase();
  const matches = q ? libraryTracks.filter((t) => (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q)) : libraryTracks;
  $('#library-meta').textContent = `${matches.length} tracks`;
  const list = $('#library-list');
  const slice = matches.slice(0, 220);
  list.innerHTML = slice.map((t) => `
    <button class="library-row" data-track="${t.id}">
      <span class="lib-id">${t.id}</span>
      <span class="lib-title">${escapeHtml(t.title)}</span>
      <span class="lib-artist">${escapeHtml(t.artist)}</span>
      <span class="lib-bpm">${fmtBpm(t.bpm)}</span>
      <span class="lib-dur">${fmtTime((t.duration || 0) * 1000)}</span>
    </button>`).join('') || `<div class="empty-state" style="padding:22px 20px">No tracks match.</div>`;
}
async function loadSimTrack(id, row) {
  if (row) row.disabled = true;
  try {
    await post('/api/sim/load', { trackId: Number(id) });
    $('#library-dialog').close();
    toast('Track loaded into the simulator.');
  } catch (err) {
    if (row) row.disabled = false;
    toast(err.message, 'error');
  }
}
async function rescanLibrary(quiet = false) {
  try {
    const data = await post('/api/library/open', {});
    libraryTracks = null;
    if (!data.count && !quiet) toast('No tracks found on the mounted USB.', 'error');
    await loadLibraryTracks(true);
    if (!quiet) toast(`Loaded ${data.count} tracks from ${data.volume.name}.`);
    return true;
  } catch (err) {
    libraryTracks = [];
    libraryLoading = false;
    $('#library-error').textContent = err.message + ' Make sure the rekordbox USB volume is mounted and readable, then press RESCAN USB.';
    if (!quiet) toast(err.message, 'error');
    return false;
  }
}

/* ------------------------------------------------------------------ wiring */
function wire() {
  $$('.mode-btn').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mode === mode) return;
    post('/api/mode', { mode: b.dataset.mode }).catch((err) => toast(err.message, 'error'));
  }));
  $('#theme-grid').addEventListener('click', (e) => {
    const b = e.target.closest('.theme-btn');
    if (!b) return;
    const theme = b.dataset.theme;
    settings = { ...settings, theme };
    renderSettings();
    sendShow({ theme });
  });
  $('#brightness').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('#brightness-val').textContent = `${v}%`;
    settings = { ...settings, brightness: v / 100 };
    sendShow({ brightness: v / 100 });
  });
  $('#intensity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('#intensity-val').textContent = `${v}%`;
    settings = { ...settings, intensity: v / 100 };
    sendShow({ intensity: v / 100 });
  });
  $('#motion').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('#motion-val').textContent = `${v / 100}×`;
    settings = { ...settings, motion: v / 100 };
    sendShow({ motion: v / 100 });
  });
  $('#punch-btn').addEventListener('click', () => {
    settings = { ...settings, punch: !settings.punch };
    renderSettings();
    sendShow({ punch: settings.punch });
  });
  $('#blackout-btn').addEventListener('click', () => {
    settings = { ...settings, blackout: !settings.blackout };
    renderSettings();
    sendShow({ blackout: settings.blackout });
  });

  // Simulator
  $('#sim-pick').addEventListener('click', openLibraryDialog);
  $('#sim-play').addEventListener('click', () => {
    post('/api/sim/control', { action: simulator.playing ? 'pause' : 'play' }).catch((err) => toast(err.message, 'error'));
  });
  $('#sim-spin').addEventListener('click', () => post('/api/sim/control', { action: 'spinback' }).catch((err) => toast(err.message, 'error')));
  $('#sim-loop').addEventListener('click', () => post('/api/sim/control', { action: 'loop' }).catch((err) => toast(err.message, 'error')));
  $('#sim-drop').addEventListener('click', () => post('/api/sim/control', { action: 'drop' }).catch((err) => toast(err.message, 'error')));
  $('#cue-pads').addEventListener('click', (e) => {
    const b = e.target.closest('.cue-pad');
    if (!b || b.disabled) return;
    post('/api/sim/control', { action: 'cue', index: Number(b.dataset.pad) }).catch((err) => toast(err.message, 'error'));
  });
  $('.wave-wrap').addEventListener('click', (e) => {
    if (mode !== 'sim' || !track) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    post('/api/sim/control', { action: 'seek', positionMs: ratio * track.durationMs }).catch((err) => toast(err.message, 'error'));
  });

  // Nanoleaf
  $('#nl-find').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const data = await post('/api/nanoleaf/discover', { scan: true });
    foundLights = data.found || [];
    renderFoundLights();
    if (foundLights.length) {
      $('#nl-error').textContent = '';
      if (!$('#nl-ip').value) $('#nl-ip').value = foundLights[0].ip;
      toast(`Found ${foundLights.length} controller${foundLights.length === 1 ? '' : 's'} on the LAN.`);
    } else {
      const hint = 'No Nanoleaf answered on this LAN. Discovery (SSDP broadcast) cannot cross a second router/subnet. If the lights use a separate router, see “Nanoleaf on a separate router / Wi-Fi?” under Connections for the three ways to bridge or route it, or enter the reachable IP manually.';
      $('#nl-error').textContent = hint;
      $('#nl-error').style.color = 'var(--muted)';
      toast(hint, 'error');
    }
  }, 'SEARCHING…'));
  $('#nl-found').addEventListener('click', (e) => {
    const b = e.target.closest('.found-item');
    if (b) $('#nl-ip').value = b.dataset.ip;
  });
  $('#nl-controllers').addEventListener('click', async (e) => {
    const b = e.target.closest('.ci-remove');
    if (!b) return;
    try {
      await post('/api/nanoleaf/remove', { ip: b.dataset.removeIp });
      foundLights = [];
      renderFoundLights();
      toast('Controller removed.');
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#nl-pair').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const ip = $('#nl-ip').value.trim();
    if (!ip) throw new Error('Enter the Nanoleaf IP address (or press FIND first).');
    toast('Hold the Nanoleaf power button for 5–7 seconds now…');
    await post('/api/nanoleaf/pair', { ip });
    toast('Nanoleaf paired.');
  }, 'PAIRING…'));
  $('#nl-refresh').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const data = await post('/api/nanoleaf/refresh', {});
    const failed = (data.results || []).filter((r) => !r.ok);
    toast(failed.length ? `Restreamed; ${failed.length} controller(s) failed: ${failed.map((f) => f.ip).join(', ')}` : 'External control re-asserted on all streaming controllers.');
  }, 'RESTREAMING…'));
  $('#nl-stream').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const ip = $('#nl-ip').value.trim();
    if (!nanoleaf.connected) {
      if (!ip) throw new Error('Enter the Nanoleaf IP address first.');
      const token = $('#nl-token').value.trim();
      if (!token && !nanoleaf.paired) throw new Error('Pair the light first, or paste an existing token.');
      await post('/api/nanoleaf/connect', { ip, token: token || undefined });
    }
    await post('/api/nanoleaf/stream', { enabled: !nanoleaf.streaming });
  }));
  $('#nl-connect').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const ip = $('#nl-ip').value.trim();
    const token = $('#nl-token').value.trim();
    if (!ip || !token) throw new Error('Enter both IP and token.');
    await post('/api/nanoleaf/connect', { ip, token });
    toast('Nanoleaf connected.');
  }));
  $('#prolink-retry').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    await post('/api/prolink/reconnect', {});
    toast('Rejoined Pro DJ Link.');
  }, 'CONNECTING…'));
  $('#vcdj-id').addEventListener('change', (e) => {
    post('/api/prolink/config', { vcdjId: Number(e.target.value) }).then(() => toast('Virtual CDJ number updated.')).catch((err) => toast(err.message, 'error'));
  });
  $('#prolink-interface').addEventListener('change', async (e) => {
    const select = e.currentTarget;
    select.disabled = true;
    try {
      await post('/api/prolink/config', { interface: select.value });
      toast(`Pro DJ Link restarted on ${select.value}.`);
    } catch (err) { toast(err.message, 'error'); }
    finally { select.disabled = false; }
  });

  // Govee
  $('#govee-add').addEventListener('click', async () => {
    const ip = $('#govee-ip').value.trim();
    const name = $('#govee-name').value.trim();
    if (!ip) { toast('Enter a Govee IP address.', 'error'); return; }
    try {
      await post('/api/govee/devices', { ip, name: name || undefined });
      $('#govee-ip').value = '';
      $('#govee-name').value = '';
      toast('Govee light added.');
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#govee-scan').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const data = await post('/api/govee/scan', { timeoutMs: 2500 });
    const devices = data?.govee?.devices || [];
    const found = data?.govee?.discovery?.found || [];
    toast(found.length ? `Found ${found.length} Govee light${found.length === 1 ? '' : 's'} on the LAN.` : 'No LAN Govee lights answered. Enable LAN Control in the Govee Home app or add the light by IP.');
    if (devices.length) renderGovee();
  }, 'SEARCHING…'));
  $('#govee-key-save').addEventListener('click', async () => {
    const input = $('#govee-api-key');
    const apiKey = input.value.trim();
    if (!apiKey) { toast('Enter the Govee cloud API key first.', 'error'); return; }
    try {
      const data = await post('/api/govee/config', { apiKey });
      govee = data.govee || govee;
      input.value = '';
      renderGovee();
      toast('Govee cloud key saved locally.');
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#govee-map').addEventListener('click', (e) => runButton(e.currentTarget, async () => {
    const data = await post('/api/govee/map', { timeoutMs: 3500 });
    if (data.govee) govee = data.govee;
    renderGovee();
    toast(`Govee mapping found ${data.map?.mapped || 0} LAN light${(data.map?.mapped || 0) === 1 ? '' : 's'}.`);
  }, 'MAPPING…'));
  $('#govee-devices').addEventListener('click', async (e) => {
    const b = e.target.closest('.gd-remove');
    if (!b) return;
    try {
      await post('/api/govee/remove', { ip: b.dataset.removeIp });
      toast('Govee light removed.');
    } catch (err) { toast(err.message, 'error'); }
  });

  // Library dialog
  $('#library-search').addEventListener('input', renderLibrary);
  $('#library-close').addEventListener('click', () => $('#library-dialog').close());
  $('#library-dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $('#library-list').addEventListener('click', (e) => {
    const b = e.target.closest('.library-row');
    if (b) loadSimTrack(b.dataset.track, b);
  });
  $('#library-rescan').addEventListener('click', (e) => runButton(e.currentTarget, () => rescanLibrary(false), 'SCANNING…'));

  // Keyboard shortcuts (simulator only)
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select') || $('#library-dialog').open) return;
    if (mode !== 'sim' || !simulator.loaded) return;
    if (e.code === 'Space') { e.preventDefault(); post('/api/sim/control', { action: simulator.playing ? 'pause' : 'play' }).catch(() => {}); }
    if (/^Digit[1-8]$/.test(e.code)) { const n = Number(e.code.slice(5)) - 1; if (cueLookup.has(n)) post('/api/sim/control', { action: 'cue', index: n }).catch(() => {}); }
  });

  // Resize
  const ro = new ResizeObserver(() => { drawWaveform(); drawPreview(); });
  ro.observe($('.wave-wrap'));
  ro.observe($('.preview-wrap'));
  setInterval(() => {
    $('#clock').textContent = new Date().toLocaleTimeString();
    if (waveformDirty) drawWaveform();
  }, 1000);
}
window.addEventListener('resize', () => { drawWaveform(); drawPreview(); });

/* Re-render waveform playhead at 30 fps for smoothness. */
function rafWave() {
  if (mode === 'sim' || mode === 'live') drawWaveform();
  waveformRaf = requestAnimationFrame(rafWave);
}

/* ------------------------------------------------------------------ boot */
renderSettings();
connectWs();
wire();
setInterval(() => { if (!ws || ws.readyState > 1) return; }, 1000);
rafWave();
