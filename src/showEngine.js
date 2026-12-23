'use strict';

const { EventEmitter } = require('events');
const {
  clamp, lerp, smoothstep, mod, mixRgb, hexToRgb, rgbToHsl, hslToRgb, shiftHue, saturate,
  hashString, seededUnit, beatAt,
} = require('./util');
const { beatToMs } = require('./anlz');
const { makeDemoLayout } = require('./layout');

const THEMES = {
  aurora: { name: 'Aurora', colors: ['#00f5d4', '#00bbf9', '#9b5de5', '#f15bb5'], motion: 1.0 },
  solar: { name: 'Solar', colors: ['#ffb703', '#fb8500', '#ff4d6d', '#8338ec'], motion: 1.05 },
  glacier: { name: 'Glacier', colors: ['#e0fbfc', '#98c1d9', '#3d5a80', '#00b4d8'], motion: 0.86 },
  ultraviolet: { name: 'Ultraviolet', colors: ['#7b2cbf', '#c77dff', '#ff4d6d', '#3a0ca3'], motion: 1.08 },
  ember: { name: 'Ember', colors: ['#ff6d00', '#ff9500', '#ff3d00', '#6a040f'], motion: 1.12 },
  prism: { name: 'Prism', colors: ['#00f5d4', '#fee440', '#ff006e', '#8338ec', '#3a86ff'], motion: 1.15 },
  acid: { name: 'Acid', colors: ['#adff00', '#00ffc8', '#00e5ff', '#ff00e5'], motion: 1.2 },
  noir: { name: 'Noir', colors: ['#f8f9fa', '#adb5bd', '#495057', '#dee2e6'], motion: 0.75 },
};

const BANK_THEMES = {
  default: 'aurora', cool: 'glacier', natural: 'aurora', hot: 'solar',
  subtle: 'noir', warm: 'ember', vivid: 'prism', club_1: 'ultraviolet', club_2: 'acid',
};

const PHRASE_ENERGY = {
  Intro: 0.36, Up: 0.68, Down: 0.44, Chorus: 0.96, Outro: 0.25,
  Bridge: 0.5, 'Verse 1': 0.58, 'Verse 2': 0.62, 'Verse 3': 0.68,
  'Verse 4': 0.72, 'Verse 5': 0.76, 'Verse 6': 0.8, Unknown: 0.56, Track: 0.6,
};
const MOOD_ENERGY = { high: 1, mid: 0.84, low: 0.68 };
const SCRUB_PLAY_STATES = new Set([8, 9]);
const WHITE = [255, 255, 255];

// Quantized CDJ loop lengths and the fixed strobe colour for each. The CDJ
// status stream does not carry the selected loop size, so the engine derives
// it from the playhead wrapping inside a loop (see recordLoopWrap). 1/8, 1/4,
// 1/2, 1 and 3/4 are the values available on current CDJ slip-loop controls;
// 1/3 is included for players that expose third-beat loop lengths.
const LOOP_STYLES = [
  { label: '1/16', beats: 1 / 16, color: '#00ffc8' },
  { label: '1/8', beats: 1 / 8, color: '#00f5ff' },
  { label: '1/4', beats: 1 / 4, color: '#ffe600' },
  { label: '1/3', beats: 1 / 3, color: '#ff9500' },
  { label: '1/2', beats: 1 / 2, color: '#ff2bd6' },
  { label: '3/4', beats: 3 / 4, color: '#9b5de5' },
  { label: '1', beats: 1, color: '#ffffff' },
  { label: '2', beats: 2, color: '#00ff6a' },
  { label: '4', beats: 4, color: '#ff3b30' },
  { label: '8', beats: 8, color: '#3a86ff' },
  { label: '16', beats: 16, color: '#c77dff' },
].map((style) => ({ ...style, rgb: hexToRgb(style.color) }));

// A backspin is a strobe, not a slow palette wash: cycle these through vertical
// bands/controller groups on every 100 ms frame.
const SPIN_STROBE_COLORS = [
  '#ffffff', '#00f5ff', '#ff2bd6', '#ffe600', '#00ff88', '#ff7a00', '#8b5cf6', '#ff3b30',
].map((hex) => hexToRgb(hex));

function loopStyleForBeats(beats) {
  if (!Number.isFinite(beats) || beats <= 0) return null;
  let best = LOOP_STYLES[0];
  let bestErr = Infinity;
  for (const style of LOOP_STYLES) {
    const err = Math.abs(Math.log(beats / style.beats));
    if (err < bestErr) { best = style; bestErr = err; }
  }
  return best;
}

function beatMsForLoop(beats, bpm) {
  const safeBpm = Number(bpm) > 0 ? Number(bpm) : 120;
  return (60000 / safeBpm) * Math.max(0.01, Number(beats) || 0);
}

// Loop strobe rate: one flash per loop pass, in flashes per second.  Short
// loops therefore get a fast strobe and 1/4, 1/2, 1 beat fall in a musical
// progression.  The upper bound matches the fastest cadence the controllers
// can show (30 Hz while a loop is active, 20 Hz otherwise).
function loopStrobeHzForLength(lengthMs) {
  const ms = Number(lengthMs);
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return clamp(1000 / Math.max(30, ms), 1.5, 15);
}

// Manual VJ mode (left stick, only when there is no live deck or no Pro Link).
// The stick's direction pushes colour bands across the physical layout and its
// magnitude controls transport speed; cumulative travel cycles the look
// families so the whole pattern library gets used.
const MANUAL_INPUT_STALE_MS = 500;
const MANUAL_LOOK_SECONDS = 2.0;

function makeLoopState() {
  return {
    active: false, since: 0, wraps: 0, lastWrapAt: 0,
    lengthMs: null, beats: null, style: null, value: null, color: null, rgb: null,
    strobeHz: 0,
  };
}

// The look families.  A look is a spatial/pattern language; the palette is
// chosen separately so two tracks with the same look still feel different.
const LOOKS = {
  ripple: { name: 'Ripple', motion: 1.0, description: 'Concentric bass ripples from the core' },
  helix: { name: 'Helix', motion: 1.06, description: 'Twin spiral arms winding with the groove' },
  prism: { name: 'Prism', motion: 1.12, description: 'Angular colour wheel around the cluster' },
  bloom: { name: 'Bloom', motion: 0.82, description: 'Slow petals opening from the centre' },
  groove: { name: 'Groove', motion: 1.02, description: 'Checker/chase cells stepping on the beat' },
  storm: { name: 'Storm', motion: 1.18, description: 'High-energy crackle and surges' },
  scan: { name: 'Scan', motion: 1.05, description: 'Horizontal scan band sweeping up and down' },
  rise: { name: 'Rise', motion: 1.04, description: 'Bands climbing upward, made for build-ups' },
  rain: { name: 'Rain', motion: 1.12, description: 'Falling bands and sparkle for drops and highs' },
  wave: { name: 'Wave', motion: 1.0, description: 'A sine wave displacing vertically across the cluster' },
  shutter: { name: 'Shutter', motion: 1.08, description: 'Horizontal slats opening and closing on the beat' },
  spiral: { name: 'Spiral', motion: 1.12, description: 'Spiral arms winding out from the core with the waveform' },
  orbit: { name: 'Orbit', motion: 1.18, description: 'Counter-rotating comets circling the cluster with amplitude' },
  tunnel: { name: 'Tunnel', motion: 1.1, description: 'Concentric tunnel rings breathing with the waveform' },
  bars: { name: 'Bars', motion: 1.06, description: 'Vertical waveform bars stepping across the wall' },
  starburst: { name: 'Starburst', motion: 1.2, description: 'Radial rays pulsing out on energy and amplitude peaks' },
  diagonal: { name: 'Diagonal', motion: 1.08, description: 'Diagonal bands that shear and cross with the groove' },
  zigzag: { name: 'Zigzag', motion: 1.14, description: 'Zig-zag ribbons moving with the waveform crest' },
};
// Base character looks remain the original eleven.  The extra families join the
// per-phrase programmes below, where waveform amplitude and phrase energy keep
// changing the pattern every bar without destabilising the track's base look.
const BASE_LOOK_NAMES = [
  'ripple', 'helix', 'prism', 'bloom', 'groove', 'storm', 'scan', 'rise', 'rain', 'wave', 'shutter',
];
const LOOK_NAMES = Object.keys(LOOKS);

// Section-level choreography.  Progress, fill and the live spectrum refine
// these values per frame in tick(); these are the section starting points.
const SECTION_STYLE = {
  Intro: { order: [0, 1, 2, 3], motion: 0.55, lum: 0.7, hue: -10 },
  Up: { order: [0, 1, 2, 3], motion: 0.8, lum: 0.78, hue: 8 },
  Chorus: { order: [3, 0, 2, 1], motion: 1.2, lum: 1.06, hue: 16 },
  Down: { order: [2, 0, 3, 1], motion: 0.9, lum: 0.95, hue: -16 },
  Bridge: { order: [1, 2, 0, 3], motion: 0.75, lum: 0.85, hue: 4 },
  Verse: { order: [0, 2, 1, 3], motion: 0.95, lum: 0.88, hue: -4 },
  Outro: { order: [0, 3, 1, 0], motion: 0.7, lum: 0.9, hue: -12 },
  Track: { order: [0, 1, 2, 3], motion: 0.85, lum: 0.88, hue: 0 },
};

// Each phrase section gets its own pattern programme. A track's base look is
// only a colour/character bias; it does not freeze the whole song into one
// pattern. Build-ups escalate, drops rotate through high-energy patterns,
// fills snap into a fast alternating pattern, and verses/bridges cycle.
const SECTION_LOOKS = {
  Intro: ['bloom', 'scan', 'rise'],
  Up: ['helix', 'rise', 'groove', 'storm'],
  Chorus: ['storm', 'rain', 'shutter', 'prism', 'wave', 'groove'],
  Down: ['ripple', 'scan', 'bloom'],
  Bridge: ['helix', 'wave', 'prism', 'scan', 'rise', 'rain'],
  Verse: ['groove', 'zigzag', 'shutter', 'helix'],
  Outro: ['bloom', 'scan', 'rise'],
  Track: ['ripple', 'helix', 'prism', 'groove', 'bloom', 'storm', 'scan', 'rise', 'rain', 'wave', 'shutter'],
};

function rotateToBase(sequence, base) {
  const i = sequence.indexOf(base);
  return i > 0 ? [...sequence.slice(i), ...sequence.slice(0, i)] : sequence;
}

// Deterministic current pattern for this deck. The same frame inputs always
// produce the same pattern, but phrase progress, fill, energy and local bars
// change it throughout the track. That is what makes a build-up look like a
// build-up, a drop like a drop, and verses/bridges like different rooms.
function patternForDeck(d, info, energy, beat, audioEnergy, audio = null) {
  const base = d.baseLook || d.look || chooseLook(d.track);
  const section = sectionKeyOf(info?.type);
  let localBeats = num(beat?.index, 0);
  if (info?.phrase && Number.isFinite(Number(info.phrase.beat))) {
    // Phrase beat numbers are 1-based, beat.index is 0-based.
    localBeats = Math.max(0, localBeats - (Number(info.phrase.beat) - 1));
  }
  // Change pattern on every bar inside a phrase.  The long anchor patterns
  // stay on the original eight-beat programme; the four-beat midpoints are
  // filled by amplitude/energy-selected families, so a 16-beat phrase gets
  // four visibly different patterns instead of two.
  const group = Math.floor(localBeats / 4);
  const localBar = Math.floor(localBeats / 8);
  const progress = clamp(num(info?.progress, 0), 0, 1);
  const fill = clamp(num(info?.fillProgress, 0), 0, 1);
  const drive = clamp(num(audioEnergy, energy), 0, 1);
  const amp = clamp(num(audio?.amplitude, drive), 0, 1);
  const ampOnset = clamp(num(audio?.amplitudeOnset, 0), 0, 1);

  // Waveform amplitude (plus the 50 Hz spectral drive when no waveform is
  // available) picks between peak and cool pattern families.  The pools use
  // the total wall geometry, so these patterns also read correctly across
  // multiple Nanoleaf controllers.
  const hot = amp >= 0.56 || ampOnset >= 0.30 || (amp >= 0.40 && energy >= 0.80) || drive >= 0.62;
  const pool = hot
    ? ['starburst', 'tunnel', 'orbit', 'spiral', 'bars', 'zigzag']
    : ['spiral', 'diagonal', 'tunnel', 'zigzag', 'orbit'];
  const variant = (offset = 0) => pool[mod(group + offset, pool.length)];

  // The last 8 beats (or any labelled fill) are a runway. Flip every 4 beats
  // through high-contrast peak/vertical patterns; the following Chorus then
  // opens up on Storm.
  if (info?.fill && fill > 0.12) {
    // Keep the first four fill phases stable; a fill is only eight beats long.
    const fillSeq = ['storm', 'rain', 'shutter', 'prism'];
    return fillSeq[Math.floor(localBeats / 4) % fillSeq.length];
  }

  // Alternate an original anchor with a new amplitude-selected pattern.  For
  // Chorus/Bridge this preserves Storm → Rain → Shutter (and Wave on the
  // bridge bar) while inserting a fresh pattern on every in-between bar.
  const alternate = (seq) => {
    if (!seq || !seq.length) return variant(0);
    if (group % 2 === 0) return seq[Math.floor(group / 2) % seq.length];
    return variant(1);
  };

  switch (section) {
    case 'Intro': {
      const seq = rotateToBase(SECTION_LOOKS.Intro, base);
      // Intro bar 1 Bloom, bar 2 Scan, bar 3 amplitude family, bar 4 Rise.
      const order = [seq[0], seq[1], variant(0), seq[2], variant(1), seq[1], variant(2), seq[2]];
      return order[group % order.length];
    }
    case 'Up': {
      // Build-ups keep their accelerating shape, but the middle bars now
      // hand over to a waveform-driven family.  A labelled fill above takes
      // over at the end.
      if (group === 0) return 'helix';
      if (group === 2) return 'rise';
      if (group === 3) return (amp >= 0.62 || energy >= 0.74) ? 'storm' : variant(1);
      if (group === 1) return variant(0);
      if (group >= 4) return (hot && group % 2 === 0) ? 'storm' : variant(2);
      return 'helix';
    }
    case 'Chorus': {
      // A drop always opens on Storm, then rotates through the original
      // eight-beat peak programme.  Each in-between bar gets a new pattern
      // chosen by the waveform/energy pools.
      return alternate(SECTION_LOOKS.Chorus);
    }
    case 'Down': {
      return alternate(rotateToBase(SECTION_LOOKS.Down, base));
    }
    case 'Bridge': {
      return alternate(rotateToBase(SECTION_LOOKS.Bridge, base));
    }
    case 'Verse': {
      if ((energy > 0.78 || amp > 0.72) && group % 2 === 0 && group >= 4) {
        return (localBar % 2 === 0) ? 'storm' : 'shutter';
      }
      return alternate(rotateToBase(SECTION_LOOKS.Verse, base));
    }
    case 'Outro': {
      return alternate(rotateToBase(SECTION_LOOKS.Outro, base));
    }
    default: {
      // No rekordbox phrase data (or a track without sections). Use the
      // analyzed waveform/band drive, so the pattern reacts to the real music.
      const seq = drive < 0.28
        ? rotateToBase(['bloom', 'wave', 'scan'], base)
        : drive > 0.5
          ? rotateToBase(['storm', 'rain', 'shutter'], base)
          : rotateToBase(['groove', 'wave', 'helix'], base);
      return alternate(seq);
    }
  }
}

// Section palettes are deliberately distinct palettes, not just hue shifts of
// one palette. Intro/Down/Outro use a cool variant, Up blends base→peak,
// Chorus opens the peak variant, Bridge is warm, Verses use the base palette
// and escalate to peak at high energy.
function mixPalette(a, b, t) {
  const t2 = clamp(num(t, 0), 0, 1);
  const len = Math.max(a?.length || 0, b?.length || 0, 1);
  const out = [];
  for (let i = 0; i < len; i++) {
    const ca = a?.[i % (a?.length || 1)] || b?.[i % (b?.length || 1)] || WHITE;
    const cb = b?.[i % (b?.length || 1)] || a?.[i % (a?.length || 1)] || WHITE;
    out.push(rgbMix(ca, cb, t2));
  }
  return out;
}

function rgbMix(a, b, t) {
  return mixRgb(a, b, t);
}

const NOTE_PC = {
  C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5,
  'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11,
};

function sectionKeyOf(type) {
  const t = String(type || '');
  if (t === 'Intro' || t === 'Up' || t === 'Chorus' || t === 'Down' || t === 'Outro') return t;
  if (t === 'Bridge') return 'Bridge';
  if (t.startsWith('Verse')) return 'Verse';
  return 'Track';
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round3(v) {
  return Math.round(clamp(num(v, 0), 0, 1) * 1000) / 1000;
}

function trackSeed(track) {
  if (!track) return 0;
  return hashString([
    track.title || '', track.artist || '', track.key || '', track.genre || '',
    track.bpm ?? '', track.structure?.bank || '', track.structure?.mood || '',
  ].join('|'));
}

function parseMusicalKey(key) {
  const s = String(key || '').trim();
  if (!s) return { num: 0, minor: false, root: null };
  const camelot = /^(\d{1,2})\s*([AaBb])$/.exec(s);
  if (camelot) {
    const n = clamp(parseInt(camelot[1], 10), 1, 12);
    return { num: n, minor: camelot[2].toLowerCase() === 'a', root: mod(n - 1, 12) };
  }
  const m = /^([A-Ga-g])([#b♯♭]?)(.*)$/.exec(s);
  if (m) {
    const nn = (m[1].toUpperCase() + m[2].replace('♯', '#').replace('♭', 'b')).toUpperCase();
    const root = NOTE_PC[nn] ?? NOTE_PC[m[1].toUpperCase()];
    const rest = m[3] || '';
    const minor = /^m(?!aj)/.test(rest) || /min/i.test(rest);
    if (root !== undefined) return { num: root + 1, minor, root };
  }
  return { num: 0, minor: false, root: null };
}

// Deterministic per-track look selection.  Genre is the strongest signal,
// then the rekordbox lighting bank/mood and BPM band; a stable hash of the
// track identity provides a small tie-break so equal-character tracks can
// still differ.
function chooseLook(track) {
  const t = track || {};
  const genre = String(t.genre || t.structure?.genre || '').toLowerCase();
  const bank = String(t.structure?.bank || '').toLowerCase();
  const mood = String(t.structure?.mood || '').toLowerCase();
  const bpm = num(t.bpm, 0);
  const scores = {
    ripple: 0.25, helix: 0.25, prism: 0.25, bloom: 0.2, groove: 0.25, storm: 0.15,
    scan: 0.18, rise: 0.18, rain: 0.16, wave: 0.2, shutter: 0.18,
  };

  const add = (re, weights) => {
    if (!re.test(genre)) return;
    for (const [name, value] of Object.entries(weights)) scores[name] += value;
  };
  add(/ambient|chill|classical|jazz|downtempo|acoustic|piano|lofi|lo-?fi|soul|blues|trip.?hop|new age/, { bloom: 2.6, ripple: 0.3, wave: 0.35, scan: 0.2 });
  add(/hip.?hop|rap|r&b|rnb|garage|house|breaks/, { groove: 2.0, helix: 0.2, wave: 0.3, rise: 0.35 });
  add(/funk|disco|boogie|latin|afrobeat|reggae/, { wave: 2.2, groove: 0.5, prism: 0.3 });
  add(/techno|electro|industrial|idm|acid|minimal|synth/, { shutter: 2.2, helix: 0.5, scan: 0.7, storm: 0.2 });
  add(/trance|psy|uplifting/, { rise: 2.4, helix: 0.4, scan: 0.6 });
  add(/progressive|tech house|deep house|melodic/, { scan: 2.4, rise: 0.8, helix: 0.3 });
  add(/drum.?and.?bass|dnb|dubstep|bass|trap|future.?bass|riddim|breakbeat/, { rain: 2.3, storm: 0.6, helix: 0.2 });
  add(/hardstyle|hardcore|metal|rock|punk|edm|gabber/, { storm: 2.5, rain: 0.3, shutter: 0.2 });
  add(/pop|dance|country|world|vocal|singer|k-?pop/, { prism: 1.9, ripple: 0.5, wave: 0.5 });

  if (bank === 'hot') { scores.storm += 0.9; scores.helix += 0.3; scores.rain += 0.3; scores.shutter += 0.2; }
  else if (bank === 'vivid') { scores.prism += 0.8; scores.helix += 0.2; scores.wave += 0.5; scores.scan += 0.3; }
  else if (bank === 'club_1') { scores.helix += 0.5; scores.storm += 0.4; scores.shutter += 0.5; scores.rise += 0.3; }
  else if (bank === 'club_2') { scores.storm += 0.7; scores.helix += 0.3; scores.rain += 0.5; scores.shutter += 0.2; }
  else if (bank === 'cool' || bank === 'natural') { scores.bloom += 0.8; scores.ripple += 0.5; scores.scan += 0.3; }
  else if (bank === 'subtle') { scores.bloom += 0.7; scores.helix += 0.3; scores.wave += 0.25; scores.scan += 0.25; }
  else if (bank === 'warm') { scores.ripple += 0.5; scores.groove += 0.5; scores.wave += 0.4; scores.rise += 0.15; }

  if (mood === 'high') { scores.storm += 0.5; scores.helix += 0.2; scores.ripple += 0.2; scores.bloom -= 0.25; scores.rain += 0.2; scores.rise += 0.15; scores.shutter += 0.15; }
  else if (mood === 'low') { scores.bloom += 0.7; scores.ripple += 0.35; scores.storm -= 0.3; scores.prism -= 0.1; scores.scan += 0.25; scores.wave += 0.15; }

  if (bpm >= 160) { scores.storm += 1.0; scores.helix += 0.3; scores.rain += 0.35; scores.shutter += 0.2; }
  else if (bpm >= 132) { scores.helix += 0.5; scores.storm += 0.35; scores.prism += 0.2; scores.rise += 0.3; scores.scan += 0.2; }
  else if (bpm >= 110) { scores.ripple += 0.45; scores.groove += 0.35; scores.wave += 0.2; }
  else if (bpm > 0 && bpm < 100) { scores.bloom += 0.8; scores.groove += 0.3; scores.scan += 0.15; scores.wave += 0.2; }

  const seed = trackSeed(t);
  BASE_LOOK_NAMES.forEach((name, i) => {
    scores[name] += seededUnit((seed + Math.imul(i + 1, 0x9e3779b1)) >>> 0) * 0.75;
  });
  let best = BASE_LOOK_NAMES[0];
  let bestScore = -Infinity;
  for (const name of BASE_LOOK_NAMES) {
    if (scores[name] > bestScore) { bestScore = scores[name]; best = name; }
  }
  return best;
}

// --- spectrum / waveform sampling -----------------------------------------

function sampleArray(arr, frac) {
  if (!arr || typeof arr.length !== 'number' || !arr.length) return null;
  const f = clamp(Number.isFinite(frac) ? frac : 0, 0, 1);
  const idx = Math.max(0, Math.min(arr.length - 1, Math.floor(f * (arr.length - 1))));
  let v = arr[idx];
  if (v && typeof v === 'object' && typeof v.value === 'number') v = v.value;
  v = Number(v);
  if (!Number.isFinite(v)) return null;
  if (v > 1.5) v /= 255; // tolerate 0..255 analysis arrays
  return clamp(v, 0, 1);
}

// Position-addressed sampling for the analysis arrays. Unlike sampleArray's
// (n-1) mapping, this treats the array as uniform time bins across the track,
// which mirrors the high-res analysis reader's floor(seconds * rate) lookup.
function sampleArrayAt(arr, frac) {
  if (!arr || typeof arr.length !== 'number' || !arr.length) return null;
  const f = clamp(Number.isFinite(frac) ? frac : 0, 0, 1);
  const idx = Math.max(0, Math.min(arr.length - 1, Math.floor(f * arr.length)));
  let v = arr[idx];
  if (v && typeof v === 'object' && typeof v.value === 'number') v = v.value;
  v = Number(v);
  if (!Number.isFinite(v)) return null;
  if (v > 1.5) v /= 255; // tolerate 0..255 analysis arrays
  return clamp(v, 0, 1);
}

function bandArray(source, name) {
  const arr = source?.[name];
  return arr && typeof arr.length === 'number' && arr.length ? arr : null;
}

function hasBandData(source) {
  return !!(bandArray(source, 'low') || bandArray(source, 'mid') || bandArray(source, 'high'));
}

function pickSpectrumSource(track) {
  if (hasBandData(track?.spectrumHd)) return { bands: track.spectrumHd, source: 'spectrumHd' };
  if (hasBandData(track?.spectrum)) return { bands: track.spectrum, source: 'spectrum' };
  return null;
}

// Real rekordbox T7 PWV7 analysis bytes top out around 127, so published
// band arrays normalized by /255 usually span only ~0..0.5. Apply a 2x band
// gain (clamped) so bass/mid/high still drive the show across the full range.
const SPECTRUM_GAIN = 2;
function sampleSpectrumBand(arr, frac) {
  const v = sampleArrayAt(arr, frac);
  if (v === null) return null;
  return clamp(v * SPECTRUM_GAIN, 0, 1);
}

function sampleSpectrumAt(track, pos) {
  const picked = pickSpectrumSource(track);
  if (!picked) return null;
  const sp = picked.bands;
  const duration = num(track?.durationMs, 0);
  const frac = duration > 0 ? clamp(num(pos, 0) / duration, 0, 1) : 0;
  const low = sampleSpectrumBand(sp.low, frac);
  const mid = sampleSpectrumBand(sp.mid, frac);
  const high = sampleSpectrumBand(sp.high, frac);
  if (low === null && mid === null && high === null) return null;
  return {
    low: low ?? mid ?? high ?? 0,
    mid: mid ?? low ?? high ?? 0,
    high: high ?? mid ?? low ?? 0,
    source: picked.source,
  };
}

function bandValueAt(arr, index) {
  if (!arr || typeof arr.length !== 'number' || !arr.length) return null;
  const i = Math.max(0, Math.min(arr.length - 1, index));
  let v = arr[i];
  if (v && typeof v === 'object' && typeof v.value === 'number') v = v.value;
  v = Number(v);
  if (!Number.isFinite(v)) return null;
  if (v > 1.5) v /= 255;
  return clamp(v * SPECTRUM_GAIN, 0, 1);
}

// Scan a short playhead window (about -100ms..+20ms) of the analysis arrays
// and measure the highest rise above the immediately preceding baseline.
// With the 50Hz spectrumHd arrays this finds real kick/snare/hat transients
// far more precisely than the 10Hz render cadence; the 900-point fallback
// still works at coarser resolution.
function bandOnsetAt(arr, track, pos) {
  if (!arr || typeof arr.length !== 'number' || !arr.length) return { level: 0, onset: 0 };
  const durationMs = num(track?.durationMs, 0);
  const len = arr.length;
  const frac = durationMs > 0 ? clamp(num(pos, 0) / durationMs, 0, 1) : 0;
  const idx = Math.max(0, Math.min(len - 1, Math.floor(frac * len)));
  const level = bandValueAt(arr, idx) ?? 0;
  if (!(durationMs > 0)) return { level, onset: 0 };
  const samplesPerSec = len / (durationMs / 1000);
  const countFor = (ms) => Math.max(1, Math.round((ms / 1000) * samplesPerSec));
  const ahead = countFor(20);
  const scan = countFor(100);
  const gap = countFor(20);
  const baseLen = countFor(140);
  const scanStart = Math.max(0, idx - scan);
  const scanEnd = Math.min(len - 1, idx + ahead);
  const baseEnd = Math.max(0, scanStart - gap);
  const baseStart = Math.max(0, baseEnd - baseLen);
  let baseSum = 0;
  let baseCount = 0;
  for (let i = baseStart; i < baseEnd; i++) {
    const v = bandValueAt(arr, i);
    if (v !== null) { baseSum += v; baseCount++; }
  }
  // At the very start of the track there is no history; use the first sample
  // in the scan window as the baseline so a sustained loud intro is not
  // mistaken for a transient every frame.
  const baseline = baseCount ? baseSum / baseCount : (bandValueAt(arr, scanStart) ?? level);
  let peak = baseline;
  for (let i = scanStart; i <= scanEnd; i++) {
    const v = bandValueAt(arr, i);
    if (v !== null && v > peak) peak = v;
  }
  const onset = clamp((peak - baseline - 0.06) * 2.4, 0, 1);
  return { level, onset };
}

function sampleWaveformAt(track, pos) {
  const duration = num(track?.durationMs, 0);
  const frac = duration > 0 ? clamp(num(pos, 0) / duration, 0, 1) : 0;
  return sampleArray(track?.waveform, frac);
}

// --- palette / geometry helpers -------------------------------------------

function alternatePalette(palette) {
  const c0 = palette[0] || WHITE;
  const c1 = palette[1] || c0;
  const c2 = palette[2] || c1;
  const c3 = palette[3] || c2;
  return [shiftHue(c3, 38), shiftHue(c0, 24), shiftHue(c1, 46), shiftHue(c2, 16)];
}

function panelGroupIndex(panel, index, layout) {
  if (!panel) return 0;
  const raw = panel.controllerIndex ?? panel.controller ?? panel.groupIndex ?? panel.group ?? panel.controllerId;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  if (typeof raw === 'string' && raw) {
    if (Array.isArray(layout?.controllers)) {
      const ci = layout.controllers.findIndex((c) => c && (c.id === raw || c.controllerId === raw || c.name === raw));
      if (ci >= 0) return ci;
    }
    return hashString(raw) % 8;
  }
  if (Array.isArray(layout?.controllers) && layout.controllers.length > 1) {
    // Multi-controller layouts may not tag every panel. Split panels
    // deterministically so controllers still show coherent but distinct
    // patterns.
    const count = layout.controllers.length;
    const per = Math.max(1, Math.ceil((layout.panels?.length || 1) / count));
    return Math.floor(index / per) % count;
  }
  return 0;
}

// --- look renderers -------------------------------------------------------

function lookRipple(ctx) {
  const { r, colors, songT, motion, beatPhase, beatPulse, seedPhase, low, mid, high, energy, groupPhase } = ctx;
  const [c0, c1, c2, c3] = colors;
  const travel = songT * (0.9 + 0.35 * motion) + groupPhase * 0.45 + seedPhase * 0.15;
  const rings = 0.5 + 0.5 * Math.sin(r * 11 * (0.8 + 0.2 * motion) - travel * 2.2 + beatPhase * 1.1);
  const rings2 = 0.5 + 0.5 * Math.sin(r * 5.5 - travel * 1.25 + seedPhase + 0.9);
  const core = Math.exp(-r * r * 3.2);
  const waveFront = Math.exp(-Math.pow((r - (1 - beatPhase) * 1.1) * 4.2, 2));
  const outer = smoothstep(0.55, 1.2, r);
  let col = mixRgb(c0, c1, clamp(rings * 0.75 + 0.15 + 0.2 * mid));
  col = mixRgb(col, c2, clamp(rings2 * 0.55 + 0.18 * mid));
  col = mixRgb(col, c3, clamp(core * (0.35 + 0.65 * low) + 0.2 * beatPulse * core));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.18 * high * outer * (0.5 + 0.5 * rings2)));
  const lum = 0.5 + 0.2 * energy + 0.26 * low * core + 0.12 * mid * rings
    + 0.14 * high * outer * rings2 + 0.1 * beatPulse * waveFront;
  return { color: col, lum };
}

function lookHelix(ctx) {
  const { r, a, colors, songT, motion, beatPhase, beatPulse, seedPhase, low, mid, high, energy, groupPhase } = ctx;
  const [c0, c1, c2, c3] = colors;
  const spin = songT * (0.65 + 0.9 * energy) * motion + beatPhase * 0.55 + groupPhase;
  const twist = a + r * 4.2 - spin * 1.4;
  const armA = 0.5 + 0.5 * Math.sin(twist * 2 + seedPhase);
  const armB = 0.5 + 0.5 * Math.sin(twist * 2 + Math.PI);
  const arm = Math.pow(Math.max(armA, armB), 2.2);
  const rungs = 0.5 + 0.5 * Math.sin(r * 18 + a * 2 + songT * (1.4 + 0.5 * energy) + groupPhase);
  let col = mixRgb(c0, c1, clamp(armA * 0.9 + 0.05));
  col = mixRgb(col, c2, clamp(0.55 * armB * (0.4 + 0.6 * mid)));
  col = mixRgb(col, c3, clamp(0.42 * arm + 0.2 * low * Math.exp(-r * r * 2.5)));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.3), clamp(0.14 * high * smoothstep(0.55, 1, rungs)));
  const lum = 0.48 + 0.18 * energy + 0.24 * arm + 0.12 * low * Math.exp(-r * r * 2.4)
    + 0.1 * mid * armB + 0.1 * high * smoothstep(0.5, 1, rungs) + 0.07 * beatPulse * arm;
  return { color: col, lum };
}

function lookPrism(ctx) {
  const { r, a, colors, songT, motion, beatPulse, seedPhase, low, mid, high, energy, groupPhase } = ctx;
  const c0 = colors[0];
  const c1 = colors[1] || c0;
  const baseHue = rgbToHsl(c0)[0];
  const hue = mod(
    baseHue + a / (Math.PI * 2)
    + songT * (0.02 + 0.045 * mid) * motion
    + groupPhase * 0.06 + seedPhase * 0.02,
    1,
  );
  const light = clamp(
    0.2 + 0.26 * energy + 0.18 * low * Math.exp(-r * r * 2.2)
    + 0.12 * high * smoothstep(0.4, 1.1, r) + 0.08 * beatPulse,
    0.08, 0.68,
  );
  const sat = clamp(0.56 + 0.3 * mid + 0.07 * energy, 0, 1);
  let col = hslToRgb([hue, sat, light]);
  col = mixRgb(col, c1, clamp(0.26 * Math.exp(-r * r * 2.0) + 0.12 * (1 - mid)));
  col = mixRgb(col, WHITE, clamp(0.1 * high * smoothstep(0.6, 1.15, r)));
  const lum = 0.55 + 0.2 * energy + 0.16 * light + 0.14 * low * Math.exp(-r * r * 2.0)
    + 0.08 * beatPulse + 0.05 * mid;
  return { color: col, lum };
}

function lookBloom(ctx) {
  const { r, a, colors, songT, motion, beatPulse, seedPhase, low, mid, high, energy, groupPhase } = ctx;
  const [c0, c1, c2, c3] = colors;
  const petalCount = 3 + (seedPhase > Math.PI ? 1 : 0) + (groupPhase > 0.5 ? 1 : 0);
  const petals = 0.5 + 0.5 * Math.sin(a * petalCount + r * 2.2 - songT * 0.45 * motion + seedPhase);
  const open = clamp(0.45 + 0.35 * Math.sin(songT * 0.3 + seedPhase) + 0.25 * energy, 0.15, 1);
  const petal = smoothstep(0.38, 0.95, petals) * open;
  const core = Math.exp(-r * r * (2.5 - open * 0.9));
  const outer = smoothstep(0.45, 1.2, r);
  let col = mixRgb(c0, c1, clamp(petal * 0.8 + 0.1));
  col = mixRgb(col, c2, clamp(core * (0.35 + 0.4 * low) + 0.15 * open));
  col = mixRgb(col, c3, clamp(0.3 * outer * petal + 0.2 * low * core));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.4), clamp(0.15 * high * outer * (0.5 + 0.5 * petals)));
  const lum = 0.42 + 0.18 * energy + 0.2 * low * core + 0.14 * petal
    + 0.08 * mid * petals + 0.08 * high * outer + 0.05 * beatPulse;
  return { color: col, lum };
}

function lookGroove(ctx) {
  const { r, a, x, y, colors, songT, motion, beatPhase, beatPulse, beatCount, low, mid, high, energy, groupPhase } = ctx;
  const [c0, c1, c2, c3] = colors;
  const cx = Number.isFinite(x) ? x : Math.cos(a) * r;
  const cy = Number.isFinite(y) ? y : Math.sin(a) * r;
  const chase = songT * (0.75 + 0.45 * energy) * motion + beatPhase * 0.4 + groupPhase;
  const cell = 3.9 + 1.6 * motion;
  const px = Math.floor(cx * cell + chase * 1.5);
  const py = Math.floor(cy * cell - chase * 1.1);
  const checker = ((px + py) & 1) === 0;
  const lane = 0.5 + 0.5 * Math.sin((cx * 2.6 + cy * 1.8) * Math.PI + songT * 1.6 * motion + groupPhase - beatPhase * Math.PI);
  const step = 0.5 + 0.5 * Math.sin(songT * (2.4 + 0.5 * motion) + beatPhase * Math.PI * 2 + groupPhase);
  let col = checker
    ? mixRgb(c1, c2, clamp(lane * 0.7 + 0.15))
    : mixRgb(c0, c3, clamp(lane * 0.55 + 0.12 + 0.12 * mid));
  col = mixRgb(col, c3, clamp(0.18 * low * step));
  col = mixRgb(col, mixRgb(c2, WHITE, 0.3), clamp(0.12 * high * (checker ? 1 : 0.45) * smoothstep(0.5, 1, step)));
  const bar = beatCount === 1 ? 1 : 0.4;
  const lum = 0.48 + 0.2 * energy + (checker ? 0.1 : 0.035) * beatPulse * bar
    + 0.12 * lane + 0.12 * low * step + 0.08 * mid * step + 0.08 * high * step;
  return { color: col, lum };
}

function lookStorm(ctx) {
  const { r, a, colors, songT, motion, beatPulse, seedPhase, low, mid, high, energy, groupPhase } = ctx;
  const c1 = colors[1] || colors[0];
  const c2 = colors[2] || c1;
  const c3 = colors[3] || c2;
  const surge = 0.5 + 0.5 * Math.sin(songT * (1.2 + 1.1 * energy) * motion + r * 6.5 - a * 1.7 + groupPhase);
  const crackle = Math.sin(
    a * 7 + r * 11 - songT * (5 + 5 * energy) * motion
    + seedPhase * 2 + Math.sin(songT * 2.1 + r * 9) * 1.5,
  );
  const bolt = Math.pow(0.5 + 0.5 * crackle, 7);
  const core = Math.exp(-r * r * 2.3);
  const boltMask = smoothstep(0.25, 1.15, r) * bolt;
  let col = mixRgb(c2, c1, clamp(surge * 0.8 + 0.1 * mid));
  col = mixRgb(col, c3, clamp(0.42 * boltMask + 0.35 * low * core + 0.2 * beatPulse * low));
  col = mixRgb(col, WHITE, clamp(0.22 * high * bolt + 0.07 * high * boltMask));
  const lum = 0.42 + 0.22 * energy + 0.24 * bolt * high + 0.18 * low * core
    + 0.1 * mid * surge + 0.12 * beatPulse;
  return { color: col, lum };
}

function lookScan(ctx) {
  const { x, y, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase, onsetLow = 0, onsetHigh = 0 } = ctx;
  const [c0, c1, c2, c3] = colors;
  // A horizontal band sweeps the full local Y range. Mid level drives its
  // speed, low/onsets widen it, highs shimmer along its edges.
  const sweep = Math.sin(songT * (0.55 + 0.55 * motion + 0.25 * mid) + seedPhase + groupPhase * 0.35 + beatPhase * 0.7);
  const bandY = sweep * 1.25;
  const width = 0.28 + 0.18 * low + 0.16 * onsetLow + 0.08 * mid;
  const band = Math.exp(-Math.pow((y - bandY) / width, 2));
  const band2 = Math.exp(-Math.pow((y + bandY * 0.72) / (width * 1.4), 2));
  const shimmer = 0.5 + 0.5 * Math.sin(x * 5 + y * 9 + songT * 3.2 + seedPhase);
  const edge = smoothstep(0.5, 1.15, Math.abs(y));
  let col = mixRgb(c0, c1, clamp(0.25 + 0.3 * (y * 0.5 + 0.5) + 0.15 * mid));
  col = mixRgb(col, c2, clamp(0.45 * band + 0.2 * band2));
  col = mixRgb(col, c3, clamp(0.3 * low * Math.exp(-y * y * 2.2) + 0.2 * onsetLow * band));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.18 * high * edge * shimmer + 0.16 * onsetHigh * band * shimmer));
  const lum = 0.45 + 0.2 * energy + 0.34 * band + 0.12 * band2 + 0.1 * mid * shimmer
    + 0.12 * low * Math.exp(-y * y * 2.2) + 0.12 * onsetLow * band + 0.1 * onsetHigh * edge * shimmer;
  return { color: col, lum };
}

function lookRise(ctx) {
  const { r, y, colors, songT, motion, seedPhase, low, mid, high, energy, groupPhase, progress = 0, fillRamp = 0, onsetLow = 0, onsetHigh = 0 } = ctx;
  const [c0, c1, c2, c3] = colors;
  // Bands climb toward +Y. Progress, fill and energy accelerate the climb so
  // an Up section visibly builds.
  const speed = 0.45 + 0.75 * energy + 0.55 * progress + 0.4 * fillRamp + 0.25 * mid;
  const spacing = 0.72 + 0.1 * mid;
  const phase = mod((y - songT * speed * motion * 0.6) / spacing + seedPhase / (Math.PI * 2) + groupPhase * 0.08, 1);
  const front = Math.pow(1 - phase, 2.4);
  let col = mixRgb(c0, c1, clamp(0.2 + 0.25 * phase + 0.15 * mid));
  col = mixRgb(col, c2, clamp(0.55 * front));
  col = mixRgb(col, c3, clamp(0.2 * low * Math.exp(-r * r * 2.5) + 0.25 * front * low));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.16 * high * front + 0.14 * onsetHigh * front));
  const lum = 0.4 + 0.2 * energy + 0.42 * front + 0.1 * mid * (1 - phase)
    + 0.12 * low * Math.exp(-r * r * 2.2) + 0.15 * onsetLow * front + 0.08 * onsetHigh * front;
  return { color: col, lum };
}

function lookRain(ctx) {
  const { x, y, r, colors, songT, motion, seedPhase, low, mid, high, energy, groupPhase, onsetLow = 0, onsetHigh = 0 } = ctx;
  const [c0, c1, c2, c3] = colors;
  // Columns of falling drops plus high-end drizzle. High-band hits and
  // onsets make the sparkle pop; low-band kicks light the core.
  const speed = (0.7 + 0.8 * energy + 0.25 * high) * motion;
  const spacing = 0.62;
  const laneWave = 0.5 + 0.5 * Math.sin(x * 6.5 + seedPhase * 2 + groupPhase * 0.6);
  const lane = smoothstep(0.35, 0.95, laneWave);
  const phase = mod((y + songT * speed) / spacing + laneWave * 0.6 + groupPhase * 0.09, 1);
  const drop = Math.pow(1 - phase, 5) * (0.35 + 0.65 * lane);
  const drizzle = 0.5 + 0.5 * Math.sin(y * 16 + x * 9 + songT * 5.5 + seedPhase);
  const sparkle = Math.pow(0.5 + 0.5 * Math.sin(x * 13 - y * 11 + songT * 8 + seedPhase * 3), 6);
  const core = Math.exp(-r * r * 2.4);
  let col = mixRgb(c2, c1, clamp(0.3 + 0.4 * lane + 0.2 * mid));
  col = mixRgb(col, c0, clamp(0.28 * drop));
  col = mixRgb(col, c3, clamp(0.25 * low * core + 0.22 * onsetLow * core + 0.18 * drop * high));
  col = mixRgb(col, mixRgb(WHITE, c1, 0.25), clamp((0.18 * high + 0.22 * onsetHigh) * sparkle + 0.12 * onsetHigh * drop));
  const lum = 0.42 + 0.2 * energy + 0.42 * drop * (0.5 + 0.5 * high) + 0.12 * drizzle
    + 0.14 * low * core + 0.12 * onsetHigh * sparkle + 0.14 * onsetLow * drop;
  return { color: col, lum };
}

function lookWave(ctx) {
  const { x, y, r, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase, onsetMid = 0, onsetHigh = 0 } = ctx;
  const [c0, c1, c2, c3] = colors;
  // A sine wave whose vertical displacement travels across local X. Mids and
  // mid onsets drive its amplitude; highs sparkle at the crest.
  const drive = 0.6 + 0.4 * motion;
  const amp = 0.55 + 0.18 * low + 0.08 * mid + 0.22 * onsetMid;
  const waveArg = x * 3.4 * drive + songT * (1.15 + 0.4 * energy) * motion
    + seedPhase + groupPhase * 0.4 + beatPhase * 0.8;
  const center = amp * Math.sin(waveArg) + 0.18 * Math.sin(x * 7.1 - songT * 0.9 * motion + groupPhase);
  const dist = Math.abs(y - center);
  const band = Math.exp(-Math.pow(dist * 5.2, 2));
  const halo = Math.exp(-Math.pow(dist * 2.2, 2));
  const crest = Math.max(0, Math.sin(waveArg));
  let col = mixRgb(c0, c1, clamp(0.2 + 0.35 * (0.5 + 0.5 * Math.sin(x * 2 + seedPhase))));
  col = mixRgb(col, c2, clamp(0.5 * band + 0.16 * halo));
  col = mixRgb(col, c3, clamp(0.28 * low * Math.exp(-y * y * 2.4) + 0.22 * band * mid + 0.18 * onsetMid * band));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp((0.18 * high + 0.16 * onsetHigh) * crest * halo));
  const lum = 0.42 + 0.2 * energy + 0.42 * band + 0.12 * halo + 0.12 * mid * (0.5 + 0.5 * crest)
    + 0.12 * low * Math.exp(-y * y * 2.2) + 0.14 * onsetMid * band + 0.1 * onsetHigh * crest * halo;
  return { color: col, lum };
}

function lookShutter(ctx) {
  const { x, y, r, colors, songT, motion, beatPulse, seedPhase, low, mid, high, energy, groupPhase, onsetLow = 0, onsetHigh = 0 } = ctx;
  const [c0, c1, c2, c3] = colors;
  // Horizontal slats open on the beat and snap wider on kicks/high onsets.
  const open = clamp(0.35 + 0.5 * beatPulse + 0.15 * low + 0.22 * onsetHigh + 0.1 * onsetLow, 0.08, 1);
  const slats = 0.5 + 0.5 * Math.cos(y * (10 + 5 * energy) + seedPhase + groupPhase * 0.5 + 0.2 * Math.sin(songT * 0.7));
  const gap = Math.pow(slats, 1.2 + 2.4 * open);
  const edge = smoothstep(0.45, 1.2, Math.abs(y));
  const lane = 0.5 + 0.5 * Math.sin(x * 4.5 + songT * 1.8 * motion + groupPhase * 0.5 + seedPhase);
  let col = mixRgb(c0, c1, clamp(0.25 + 0.35 * gap + 0.2 * lane));
  col = mixRgb(col, c2, clamp(0.42 * gap * (0.5 + 0.5 * open)));
  col = mixRgb(col, c3, clamp(0.2 * low * Math.exp(-r * r * 2.4) + 0.18 * onsetLow * gap));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.14 * high * gap + 0.18 * onsetHigh * gap * edge + 0.1 * onsetHigh * lane));
  const lum = 0.4 + 0.2 * energy + 0.45 * gap + 0.1 * lane + 0.12 * low * Math.exp(-r * r * 2.2)
    + 0.14 * onsetHigh * gap + 0.1 * onsetLow * gap;
  return { color: col, lum };
}

function lookSpiral(ctx) {
  const {
    r, a, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const spin = songT * (0.55 + 0.55 * energy) * motion + beatPhase * 0.35 + groupPhase * 0.45;
  const twist = a * 2.6 + r * (7 + 5 * ampN) - spin * 2.1 + seedPhase;
  const arm = Math.pow(0.5 + 0.5 * Math.cos(twist), 1.8);
  const reach = 0.42 + 0.3 * ampN + 0.18 * energy;
  const radial = Math.exp(-Math.pow((r - reach) * 3.2, 2));
  const core = Math.exp(-r * r * 2.4);
  const halo = 0.5 + 0.5 * Math.sin(twist * 0.55 + a * 1.7 + seedPhase * 0.7);
  let col = mixRgb(c0, c1, clamp(0.22 + 0.3 * arm + 0.18 * halo));
  col = mixRgb(col, c2, clamp(0.48 * arm * (0.55 + 0.45 * ampN) + 0.16 * radial));
  col = mixRgb(col, c3, clamp(0.2 * low * core + 0.24 * ampOnset * arm + 0.12 * mid * halo));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.15 * high * arm * radial + 0.14 * ampOnset * arm));
  const lum = 0.36 + 0.20 * energy + 0.38 * arm * (0.55 + 0.45 * ampN)
    + 0.13 * radial + 0.09 * low * core + 0.10 * ampOnset * arm;
  return { color: col, lum };
}

function lookOrbit(ctx) {
  const {
    r, a, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    progress = 0, amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const angle = songT * (0.62 + 0.72 * energy) * motion + beatPhase * 0.5 + seedPhase + groupPhase;
  const orbitRadius = clamp(
    0.34 + 0.25 * progress + 0.26 * ampN + 0.04 * Math.sin(songT * 0.7 + seedPhase),
    0.12, 0.95,
  );
  const ring = Math.exp(-Math.pow((r - orbitRadius) * 6.2, 2));
  const spot = Math.pow(0.5 + 0.5 * Math.cos(a * 2 - angle), 5);
  const trail = Math.pow(0.5 + 0.5 * Math.cos(a * 2 - angle - 0.65), 2);
  const core = Math.exp(-r * r * 2.4);
  let col = mixRgb(c0, c1, clamp(0.18 + 0.28 * trail + 0.26 * ring));
  col = mixRgb(col, c2, clamp(0.5 * spot * ring * (0.45 + 0.55 * ampN) + 0.12 * trail));
  col = mixRgb(col, c3, clamp(0.18 * low * core + 0.25 * ampOnset * spot * ring + 0.14 * mid * trail));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.4), clamp(0.2 * high * spot * ring));
  const lum = 0.36 + 0.18 * energy + 0.36 * ring * (0.35 + 0.65 * trail)
    + 0.4 * spot * ring * (0.55 + 0.45 * ampN) + 0.08 * low * core + 0.12 * ampOnset * spot * ring;
  return { color: col, lum };
}

function lookTunnel(ctx) {
  const {
    r, a, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    progress = 0, amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const speed = (1.25 + 0.85 * energy) * motion;
  const scale = 7.5 + 4.5 * ampN + 1.2 * progress;
  const rings = Math.pow(0.5 + 0.5 * Math.cos(r * scale - songT * speed + seedPhase + beatPhase * 0.4), 5);
  const gate = Math.pow(0.5 + 0.5 * Math.sin(a * 6 + r * 2.4 - songT * (0.8 + 0.5 * energy) * motion + groupPhase * 0.5), 2);
  const center = Math.exp(-r * r * 2.6);
  let col = mixRgb(c0, c1, clamp(0.16 + 0.3 * gate + 0.22 * center));
  col = mixRgb(col, c2, clamp(0.52 * rings * (0.6 + 0.4 * ampN) + 0.15 * gate * center));
  col = mixRgb(col, c3, clamp(0.2 * low * center + 0.22 * ampOnset * rings + 0.12 * mid * gate));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.16 * high * rings + 0.12 * ampOnset * rings));
  const lum = 0.35 + 0.18 * energy + 0.42 * rings * (0.55 + 0.45 * ampN)
    + 0.12 * gate + 0.1 * low * center + 0.11 * ampOnset * rings;
  return { color: col, lum };
}

function lookBars(ctx) {
  const {
    x, y, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    progress = 0, amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const nx = x - 0.5;
  const barPhase = nx * 11 + seedPhase * 0.35 + groupPhase * 0.3;
  const bar = 0.5 + 0.5 * Math.cos(barPhase);
  const height = clamp(0.34 + 0.28 * energy + 0.34 * ampN + 0.12 * mid + 0.08 * progress, 0.08, 0.94);
  const level = 0.5 + 0.5 * Math.sin(y * 4.6 + seedPhase + groupPhase * 0.45 + barPhase * 0.35);
  const gate = smoothstep(height - 0.16, height + 0.16, level);
  const cap = Math.exp(-Math.pow((level - height) * 6, 2));
  const sweep = 0.5 + 0.5 * Math.sin(nx * 9 - songT * (1.1 + 0.8 * energy) * motion + groupPhase);
  let col = mixRgb(c0, c1, clamp(0.16 + 0.3 * bar + 0.18 * sweep));
  col = mixRgb(col, c2, clamp(0.45 * gate * (0.5 + 0.5 * ampN) * (0.55 + 0.45 * bar)));
  col = mixRgb(col, c3, clamp(0.2 * low * gate + 0.2 * ampOnset * cap + 0.1 * mid * bar));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.16 * high * gate * cap + 0.1 * ampOnset * gate));
  const lum = 0.32 + 0.18 * energy + 0.3 * gate * (0.5 + 0.5 * ampN) + 0.18 * cap
    + 0.08 * low * gate + 0.1 * ampOnset * cap;
  return { color: col, lum };
}

function lookStarburst(ctx) {
  const {
    r, a, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    progress = 0, amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const rayMask = Math.pow(0.5 + 0.5 * Math.cos(a * 9 + seedPhase + 0.3 * Math.sin(songT * 0.8)), 2.4);
  const tipWave = 0.5 + 0.5 * Math.sin(
    r * (9 + 5 * ampN) - songT * (1.1 + 0.7 * energy) * motion + beatPhase * 1.2 + groupPhase,
  );
  const tips = Math.pow(tipWave, 2.2);
  const reach = clamp(0.4 + 0.35 * ampN + 0.25 * progress, 0.2, 1.15);
  const arm = rayMask * Math.exp(-Math.pow((r - reach * 0.7) * 2.2, 2));
  const core = Math.exp(-r * r * 2.2);
  let col = mixRgb(c0, c1, clamp(0.16 + 0.34 * rayMask + 0.18 * core));
  col = mixRgb(col, c2, clamp(0.44 * arm * (0.55 + 0.45 * ampN) + 0.22 * tips * rayMask));
  col = mixRgb(col, c3, clamp(0.2 * low * core + 0.25 * ampOnset * arm + 0.12 * mid * rayMask));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.4), clamp(0.18 * high * arm * tips + 0.15 * ampOnset * arm));
  const lum = 0.35 + 0.18 * energy + 0.4 * arm * (0.55 + 0.45 * ampN) + 0.16 * tips * rayMask
    + 0.08 * low * core + 0.12 * ampOnset * arm;
  return { color: col, lum };
}

function lookDiagonal(ctx) {
  const {
    x, y, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    progress = 0, amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const slope = 0.85 + 0.25 * Math.sin(songT * 0.2 + seedPhase);
  const diag = (x * slope + y) * (6.5 + 3.2 * ampN)
    - songT * (1.0 + 0.7 * energy) * motion + seedPhase + groupPhase * 0.45;
  const wave = 0.5 + 0.5 * Math.sin(diag + beatPhase * 0.8);
  const cross = 0.5 + 0.5 * Math.cos((x - y * slope) * 4.2 + songT * 0.9 * motion + seedPhase);
  const edge = Math.exp(-Math.pow(Math.sin(diag), 2) * 7);
  const core = Math.exp(-Math.pow(x * x + y * y, 2) * 0.6);
  let col = mixRgb(c0, c1, clamp(0.18 + 0.32 * wave + 0.2 * cross));
  col = mixRgb(col, c2, clamp(0.45 * edge * (0.55 + 0.45 * ampN) + 0.16 * cross));
  col = mixRgb(col, c3, clamp(0.18 * low * core + 0.22 * ampOnset * edge + 0.12 * mid * wave));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.15 * high * edge * wave + 0.1 * ampOnset * cross));
  const lum = 0.34 + 0.18 * energy + 0.38 * edge * (0.55 + 0.45 * ampN)
    + 0.14 * cross + 0.08 * low * core + 0.1 * ampOnset * edge + 0.08 * (progress || 0);
  return { color: col, lum };
}

function lookZigzag(ctx) {
  const {
    x, y, colors, songT, motion, beatPhase, seedPhase, low, mid, high, energy, groupPhase,
    progress = 0, amp = energy, ampOnset = 0,
  } = ctx;
  const [c0, c1, c2, c3] = colors;
  const ampN = clamp(num(amp, energy), 0, 1);
  const crest = 0.34 + 0.22 * ampN + 0.12 * progress;
  const xPhase = x * (4.5 + 2.0 * ampN) + seedPhase + groupPhase * 0.3;
  const zig = Math.sin(xPhase + songT * 0.7 * motion) * crest;
  const z1 = y - (0.25 + zig);
  const z2 = y - (-0.45 + 0.55 * Math.sin(xPhase + 1.4 + songT * 0.55 * motion));
  const ribbon = Math.exp(-z1 * z1 * 18);
  const ribbon2 = Math.exp(-z2 * z2 * 18);
  const crestLine = Math.max(ribbon * 0.9, ribbon2 * 0.6);
  const halo = Math.max(ribbon, ribbon2) * 0.35;
  let col = mixRgb(c0, c1, clamp(0.16 + 0.28 * ribbon + 0.18 * ribbon2));
  col = mixRgb(col, c2, clamp(0.46 * crestLine * (0.55 + 0.45 * ampN) + 0.14 * halo));
  col = mixRgb(col, c3, clamp(0.18 * low * ribbon + 0.24 * ampOnset * crestLine + 0.1 * mid * ribbon2));
  col = mixRgb(col, mixRgb(c3, WHITE, 0.35), clamp(0.17 * high * crestLine + 0.1 * ampOnset * ribbon));
  const lum = 0.34 + 0.18 * energy + 0.42 * crestLine * (0.55 + 0.45 * ampN) + 0.1 * halo
    + 0.08 * low * ribbon + 0.1 * ampOnset * crestLine;
  return { color: col, lum };
}

const LOOK_RENDER = {
  ripple: lookRipple,
  helix: lookHelix,
  prism: lookPrism,
  bloom: lookBloom,
  groove: lookGroove,
  storm: lookStorm,
  scan: lookScan,
  rise: lookRise,
  rain: lookRain,
  wave: lookWave,
  shutter: lookShutter,
  spiral: lookSpiral,
  orbit: lookOrbit,
  tunnel: lookTunnel,
  bars: lookBars,
  starburst: lookStarburst,
  diagonal: lookDiagonal,
  zigzag: lookZigzag,
};

function idleStatus() {
  return {
    playState: 0, isPlaying: false, trackId: 0, trackBPM: null, effectivePitch: 1,
    isOnAir: false, isMaster: false, isSync: false, beat: null, beatInMeasure: 0,
    beatsUntilCue: null, isEmergencyMode: false, trackDeviceId: 0, trackSlot: 0,
  };
}

function makeDeck(id) {
  return {
    id,
    track: null,
    status: idleStatus(),
    statusAt: 0,
    trackLoadedAt: 0,
    position: { valid: false, pos: 0, at: 0, velocity: 1, smoothed: 1, lastRaw: 1, lastAt: 0, lastCueAt: 0, lastJumpAt: 0, negative: 0, positive: 0 },
    fallback: { anchor: null },
    flashes: [],
    spin: { active: false, speed: 0, startedAt: 0, direction: -1 },
    scrub: { active: false, speed: 0, forward: false },
    loop: makeLoopState(),
    phrase: { index: -1, type: null, changedAt: 0, energy: 0.55 },
    palette: null, palettePrev: null, paletteAt: 0, paletteTheme: null,
    paletteManual: false, paletteHueShift: 0,
    baseLook: null, look: 'ripple', lookSeed: 0.5, lookAt: 0,
    palettes: null, sectionLookKey: null, sectionPatternAt: 0,
    audio: { low: 0.3, mid: 0.25, high: 0.2, at: 0, source: 'energy', initialized: false, onsetLow: 0, onsetMid: 0, onsetHigh: 0, amplitude: null, amplitudeOnset: 0, amplitudeSource: 'energy' },
    performanceAt: 0,
    playStartedAt: 0,
    dropFlash: null,
    dropHold: null,
    lastBeat: null,
    lastEventAt: 0,
    lastError: null,
  };
}

class ShowEngine extends EventEmitter {
  constructor({ layout, settings } = {}) {
    super();
    this.layout = layout || makeDemoLayout();
    this.settings = {
      theme: 'auto', brightness: 0.82, intensity: 0.7, punch: true, blackout: false, motion: 1,
      ...(settings || {}),
    };
    this.mode = 'live';
    // Ephemeral performance override (R2 on the Brick): every Nanoleaf panel
    // is held at RGB white until toggled off.  It is deliberately not part of
    // the persisted show settings.
    this.whiteout = false;
    // Momentary L2 performance trigger: red/blue strobe at the fastest output
    // cadence.  The light loop speeds up while this is held; blackout still
    // wins over it, while it intentionally takes over a white wash.
    this.strobeActive = false;
    this.decks = new Map();
    this.simDeckId = 100;
    this.focusId = null;
    this.focusChangedAt = 0;
    this.globalFlash = null;
    this.lastTick = 0;
    this.eventSeq = 0;
    this.prolinkConnected = false;
    this.manualInput = { x: 0, y: 0, engaged: false, at: 0 };
    this.manual = {
      active: false, x: 0, y: 0, speed: 0, phase: 0, clock: 0, travel: 0,
      look: 'ripple', lastAt: 0,
    };
  }

  ensureDeck(id) {
    const key = Number(id);
    if (!this.decks.has(key)) this.decks.set(key, makeDeck(key));
    return this.decks.get(key);
  }

  setLayout(layout) {
    if (layout?.panels?.length) {
      this.layout = layout;
      this.emit('layout', layout);
    }
  }

  setSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    // A manual theme change should take effect immediately, even mid-track.
    for (const d of this.decks.values()) {
      if (d.track) this.pickTheme(d, Date.now());
    }
  }

  setWhiteout(enabled) {
    this.whiteout = !!enabled;
    return this.whiteout;
  }

  setStrobe(enabled) {
    this.strobeActive = !!enabled;
    return this.strobeActive;
  }

  setMode(mode) {
    if (mode !== 'live' && mode !== 'sim') return;
    if (this.mode === mode) return;
    this.mode = mode;
    this.focusId = null;
    this.focusChangedAt = Date.now();
  }

  setProlinkConnected(connected) {
    this.prolinkConnected = !!connected;
  }

  setManualInput(input = {}, now = Date.now()) {
    const x = Number(input.x);
    const y = Number(input.y);
    this.manualInput = {
      x: Number.isFinite(x) ? clamp(x, -1, 1) : 0,
      y: Number.isFinite(y) ? clamp(y, -1, 1) : 0,
      engaged: input.engaged === true,
      at: Number.isFinite(Number(input.at)) ? Number(input.at) : now,
    };
  }

  manualActive(now = Date.now()) {
    const input = this.manualInput;
    if (!input || !input.engaged) return false;
    if (now - input.at > MANUAL_INPUT_STALE_MS) {
      input.engaged = false;
      return false;
    }
    if (Math.hypot(input.x, input.y) < 0.12) return false;
    if (this.settings.blackout || this.whiteout) return false;
    if (this.prolinkConnected) {
      for (const d of this.decks.values()) {
        if (d.status && d.status.isPlaying) return false;
      }
    }
    return true;
  }

  setTrack(deckId, track, now = Date.now()) {
    const d = this.ensureDeck(deckId);
    d.track = track;
    d.trackLoadedAt = now;
    d.position = { valid: false, pos: 0, at: now, velocity: 1, smoothed: 1, lastRaw: 1, lastAt: 0, lastCueAt: 0, lastJumpAt: 0, negative: 0, positive: 0 };
    d.fallback = { anchor: null };
    d.flashes = [];
    d.spin = { active: false, speed: 0, startedAt: 0, direction: -1 };
    d.scrub = { active: false, speed: 0, forward: false };
    d.loop = makeLoopState();
    d.phrase = { index: -1, type: null, changedAt: now, energy: 0.55 };
    d.dropFlash = null;
    d.dropHold = null;
    d.audio = { low: 0.3, mid: 0.25, high: 0.2, at: 0, source: 'energy', initialized: false, amplitude: null, amplitudeOnset: 0, amplitudeSource: 'energy' };
    d.performanceAt = now;
    d.playStartedAt = 0;
    d.lastBeat = null;
    this.pickLook(d, now);
    this.pickTheme(d, now);
    this.emit('track', { deckId: d.id, track, at: now });
  }

  clearTrack(deckId) {
    const d = this.ensureDeck(deckId);
    d.track = null;
    d.position.valid = false;
    d.flashes = [];
    d.audio = { low: 0.3, mid: 0.25, high: 0.2, at: 0, source: 'energy', initialized: false, amplitude: null, amplitudeOnset: 0, amplitudeSource: 'energy' };
  }

  removeDeck(deckId) {
    const key = Number(deckId);
    this.decks.delete(key);
    if (this.focusId === key) this.focusId = null;
  }

  pickLook(d, now = Date.now()) {
    const track = d.track;
    d.baseLook = chooseLook(track);
    d.look = d.baseLook;
    d.lookSeed = track ? seededUnit(trackSeed(track)) : 0.5;
    d.lookAt = now;
    return d.look;
  }

  pickTheme(d, now) {
    const track = d.track;
    const themeSetting = this.settings.theme;
    const manualId = themeSetting && themeSetting !== 'auto'
      ? (THEMES[themeSetting] ? themeSetting : 'aurora')
      : null;
    const manual = !!manualId;
    let id = manualId;
    if (!id) {
      const bank = track?.structure?.bank || 'default';
      id = BANK_THEMES[bank] || 'aurora';
      // If the bank is unknown/default, vary musically by key/title so two
      // otherwise identical tracks still feel different.
      if ((bank === 'default' || !track?.structure) && track) {
        const options = ['aurora', 'glacier', 'solar', 'ultraviolet', 'acid', 'prism', 'ember'];
        const key = parseMusicalKey(track.key);
        id = options[(hashString(track.key || '') + key.num + hashString(track.title || '') + hashString(track.genre || '')) % options.length];
      }
    }
    const base = THEMES[id] || THEMES.aurora;
    let colors = base.colors.map((c) => hexToRgb(c));
    let hueShift = 0;
    if (!manual && track) {
      // Key + identity derive a small but clearly per-track palette.  The
      // theme/bank still supplies the musical colour family; this keeps the
      // theme coherent while giving every track its own character.
      const seed = trackSeed(track);
      const key = parseMusicalKey(track.key);
      const mood = track.structure?.mood || 'mid';
      const keyPos = key.num ? (key.num - 1) / 12 : 0;
      hueShift = (keyPos * 90 - 45) + (key.minor ? -14 : 10) + (seededUnit(seed) * 2 - 1) * 18;
      hueShift = mod(hueShift + 180, 360) - 180;
      const sat = clamp(0.92 + seededUnit((seed + 0x9e3779b9) >>> 0) * 0.22 + (mood === 'high' ? 0.05 : 0), 0.78, 1.28);
      colors = colors.map((c) => saturate(shiftHue(c, hueShift), sat));
      const rot = (key.num + hashString(track.title || '') + hashString(track.artist || '')) % colors.length;
      if (rot) colors = colors.map((_, i) => colors[(i + rot) % colors.length]);
    }
    const alt = alternatePalette(colors);
    // Build distinct section palettes from the selected theme/track palette.
    // Shift/saturate them differently so a drop is not just the same colours
    // with a different order.
    const peak = [
      shiftHue(colors[2] || colors[0], 32),
      shiftHue(colors[3] || colors[1] || colors[0], 28),
      shiftHue(colors[0] || colors[2], 168),
      shiftHue(colors[1] || colors[3] || colors[0], 188),
    ].map((c) => saturate(c, 1.12));
    const cool = colors.map((c) => saturate(shiftHue(c, -38), 0.82));
    const warm = colors.map((c) => saturate(shiftHue(c, 52), 1.08));
    d.palettePrev = d.palette || colors;
    d.palette = colors;
    d.palettes = { base: colors, peak, cool, warm, alt };
    d.paletteAt = now;
    d.paletteTheme = id;
    d.paletteManual = manual;
    d.paletteHueShift = hueShift;
    d.themeSetting = themeSetting;
  }

  updateTheme(d, now) {
    // resolve auto themes once per track; only a settings change should force
    // a new pick mid-track.
    if (d.themeSetting !== this.settings.theme) this.pickTheme(d, now);
  }

  sectionPalette(d, info, audioEnergy) {
    const base = d.palettes?.base || d.palette;
    if (!base) return [hexToRgb('#ffffff'), hexToRgb('#ffffff'), hexToRgb('#ffffff'), hexToRgb('#ffffff')];
    const p = d.palettes || { base, peak: base, cool: base, warm: base, alt: base };
    const section = sectionKeyOf(info?.type);
    const progress = clamp(num(info?.progress, 0), 0, 1);
    const fill = clamp(num(info?.fillProgress, 0), 0, 1);
    const energy = clamp(num(audioEnergy, num(info?.energy, 0.5)), 0, 1);
    switch (section) {
      case 'Intro': return mixPalette(p.cool, p.base, clamp(0.15 + progress * 0.4, 0, 1));
      case 'Up': return mixPalette(p.base, p.peak, clamp(progress * 0.85 + fill * 0.35, 0, 1));
      case 'Chorus': return p.peak;
      case 'Down': return mixPalette(p.peak, p.cool, clamp(progress * 0.85, 0, 1));
      case 'Bridge': return mixPalette(p.base, p.warm, 0.85);
      case 'Verse': return energy > 0.58 ? mixPalette(p.base, p.peak, 0.78) : energy < 0.32 ? p.cool : p.base;
      case 'Outro': return mixPalette(p.base, p.cool, clamp(0.35 + progress * 0.65, 0, 1));
      default: return energy > 0.5 ? p.peak : energy < 0.28 ? p.cool : p.base;
    }
  }

  // --- Pro DJ Link telemetry ------------------------------------------------

  ingestStatus(deckId, s, now = Date.now()) {
    const d = this.ensureDeck(deckId);
    const prev = d.status;
    const playState = Number(s.playState ?? s.state ?? 0);
    const isPlaying = s.isPlaying !== undefined ? !!s.isPlaying
      : [3, 4, 7].includes(playState);
    const bpm = s.effectiveBpm ?? (s.trackBPM && s.effectivePitch ? s.trackBPM * s.effectivePitch : s.trackBPM) ?? null;
    d.status = {
      ...d.status,
      ...s,
      playState,
      isPlaying,
      effectiveBpm: bpm,
      beat: s.beat ?? d.status.beat,
      beatInMeasure: s.beatInMeasure ?? s.beatInBar ?? d.status.beatInMeasure,
    };
    d.statusAt = now;
    if (isPlaying && !prev.isPlaying) d.playStartedAt = now;

    const looping = playState === 4;
    if (looping !== d.loop.active) {
      d.loop.active = looping;
      if (looping) {
        // A new loop starts without a known length. The first backwards
        // playhead jump inside the loop tells us which quantized value the DJ
        // selected, and therefore which strobe colour to use.
        d.loop.since = now;
        d.loop.wraps = 0;
        d.loop.lastWrapAt = 0;
        d.loop.lengthMs = null;
        d.loop.beats = null;
        d.loop.style = null;
        d.loop.value = null;
        d.loop.color = null;
        d.loop.rgb = null;
        d.loop.strobeHz = 0;
        this.emitEvent({ type: 'loopStart', deckId: d.id, at: now });
      } else {
        this.emitEvent({ type: 'loopEnd', deckId: d.id, at: now });
      }
    }
    if (prev.isOnAir !== d.status.isOnAir && d.status.isOnAir) d.performanceAt = now;

    // Fall back to beat/status interpolation for older players without
    // absolute-position packets.
    const recentPosition = d.position.valid && now - d.position.at < 350;
    if (!recentPosition && d.track) this.updateFallbackPosition(d, now);
  }

  updateFallbackPosition(d, now) {
    const track = d.track;
    const s = d.status;
    if (!track) return;
    const grid = track.beatGrid || [];
    let beatTime = null;
    if (s.beat !== null && s.beat !== undefined && grid.length) beatTime = beatToMs(grid, s.beat);
    if (beatTime === null) return;
    const a = d.fallback.anchor;
    const playing = s.isPlaying;
    let jump = null;
    if (a && s.beat !== a.beat) {
      const delta = s.beat - a.beat;
      const dt = (now - a.at) / 1000;
      if (Math.abs(delta) > Math.max(2, dt * 5) || delta < 0) {
        jump = { delta, at: now };
      }
    }
    const pitch = s.trackBPM && s.effectiveBpm ? s.effectiveBpm / s.trackBPM : 1;
    const velocity = playing ? pitch : 0;
    if (!a || s.beat !== a.beat || !playing) {
      d.fallback.anchor = { pos: beatTime, at: now, beat: s.beat, velocity };
    } else {
      // Same beat: keep the original anchor so position advances smoothly
      // between the 5 Hz status packets.
      a.velocity = velocity;
      a.playing = playing;
    }
    if (jump) {
      const cue = this.findCue(track, beatTime, 200);
      if (cue) this.cueTriggered(d, cue, now, 'beat-jump');
      else {
        d.flashes.push({ kind: 'jump', color: [120, 190, 255], at: now, duration: 420 });
        if (d.flashes.length > 8) d.flashes.shift();
        this.emitEvent({ type: deltaOrDirection(jump.delta), deckId: d.id, at: now, direction: jump.delta < 0 ? -1 : 1 });
      }
    }
  }

  ingestPosition(deckId, p, now = Date.now()) {
    const d = this.ensureDeck(deckId);
    const pos = Number(p.playhead ?? p.positionMs ?? p.position);
    if (!Number.isFinite(pos)) return;
    const s = d.status;
    const track = d.track;
    const beatDur = track && track.bpm ? 60000 / (track.bpm || 120) : 500;
    const dt = d.position.valid ? (now - d.position.at) / 1000 : 0;
    const loopingNow = s.playState === 4 || d.loop.active;
    let rawRate = null;
    let jump = false;
    let cue = null;
    let loopWrap = false;

    if (d.position.valid && dt > 0 && dt < 0.4) {
      rawRate = (pos - d.position.pos) / 1000 / dt;
      const expectedRate = s.isPlaying ? d.position.velocity : 0;
      const predicted = d.position.pos + expectedRate * 1000 * dt;
      const diff = pos - predicted;
      const looping = loopingNow;
      const scrubState = SCRUB_PLAY_STATES.has(s.playState);
      // Inside a loop the playhead wraps backwards by exactly the loop length
      // whenever it crosses the loop-out point. A loop can be as short as a
      // fraction of a beat, so this uses a tighter threshold than cue jumps.
      const loopBeatMs = 60000 / (num(s.effectiveBpm, num(track?.bpm, 120)) || 120);
      if (looping && !scrubState && !d.spin.active && diff < -Math.max(18, loopBeatMs * 0.045)) {
        this.recordLoopWrap(d, -diff, loopBeatMs, now);
        loopWrap = true;
      }
      // A one-packet discontinuity that lands on a saved cue is a hot cue.
      // While looping, backward jumps are loop wraps, not cues.
      if (!scrubState && !(looping && diff < 0)) {
        const threshold = Math.max(100, Math.min(220, beatDur * 0.42));
        if (Math.abs(diff) > threshold && Math.abs(rawRate) > 0.7) {
          jump = true;
          cue = this.findCue(track, pos, Math.max(130, beatDur * 0.35));
        }
      }
      // Spinbacks/scrubbing produce sustained reverse movement, not a single
      // landing on a cue. Keep a short count so one-bit jitter cannot trigger.
      if (rawRate < -0.16) d.position.negative++; else d.position.negative = 0;
      if (rawRate > 1.8) d.position.positive++; else d.position.positive = 0;
    } else if (d.position.valid && dt >= 0.4) {
      d.position.negative = 0;
      d.position.positive = 0;
    }

    if (jump) {
      if (cue) this.cueTriggered(d, cue, now, 'position-jump');
      else {
        d.flashes.push({ kind: 'jump', color: [120, 190, 255], at: now, duration: 420 });
        if (d.flashes.length > 8) d.flashes.shift();
        this.emitEvent({ type: pos < d.position.pos ? 'jumpBack' : 'jumpForward', deckId: d.id, at: now, positionMs: pos });
      }
      // Do not let the discontinuity poison the playback-rate estimate.
      d.position.smoothed = s.isPlaying ? (d.position.velocity > 0.2 ? d.position.velocity : 1) : 0;
      d.position.velocity = d.position.smoothed;
      d.position.lastAt = now;
      d.position.lastRaw = d.position.velocity;
    } else if (loopWrap) {
      // A loop wrap is a discontinuity, not a reverse-playback sample.
      d.position.smoothed = s.isPlaying ? (d.position.velocity > 0.2 ? d.position.velocity : 1) : 0;
      d.position.velocity = d.position.smoothed;
      d.position.lastAt = now;
      d.position.lastRaw = d.position.velocity;
    } else if (rawRate !== null) {
      if (rawRate > 6 || rawRate < -6) rawRate = null;
      if (rawRate !== null) {
        d.position.lastRaw = rawRate;
        d.position.smoothed = lerp(d.position.smoothed, rawRate, 0.38);
        d.position.velocity = d.position.smoothed;
      }
    }

    d.position.valid = true;
    d.position.pos = pos;
    d.position.at = now;

    // Reverse mode (spinback / juggle).
    const reverse = !loopingNow && d.position.smoothed < -0.16 && d.position.negative >= 1;
    if (reverse) {
      d.position.negative = d.position.negative || 1;
      if (d.position.negative >= 2) {
        if (!d.spin.active) {
          d.spin.active = true;
          d.spin.startedAt = now;
          d.spin.direction = -1;
          d.performanceAt = now;
          this.emitEvent({ type: 'spinStart', deckId: d.id, at: now });
        }
        d.spin.speed = Math.abs(d.position.smoothed);
      }
    } else if (d.spin.active && rawRate !== null && rawRate > 0.25) {
      d.spin.active = false;
      d.spin.speed = 0;
      d.performanceAt = now;
      this.emitEvent({ type: 'spinEnd', deckId: d.id, at: now });
    }

    // Forward search / platter scrubbing, treated as a high-speed "warp".
    const forwardScrub = d.position.positive >= 2 || (s.playState === 9 && d.position.smoothed > 1.6);
    if (forwardScrub) {
      d.scrub.active = true;
      d.scrub.forward = true;
      d.scrub.speed = Math.abs(d.position.smoothed);
    } else if (d.scrub.active && d.position.smoothed < 1.5) {
      d.scrub.active = false;
      d.scrub.speed = 0;
    }
  }

  recordLoopWrap(d, lengthMs, beatMs, now) {
    if (!d.loop.active || !Number.isFinite(lengthMs) || lengthMs <= 0) return;
    const beats = lengthMs / Math.max(1, beatMs);
    const style = loopStyleForBeats(beats);
    if (!style) return;
    const prevValue = d.loop.value;
    d.loop.wraps++;
    d.loop.lastWrapAt = now;
    d.loop.lengthMs = lengthMs;
    d.loop.beats = beats;
    d.loop.style = style;
    d.loop.value = style.label;
    d.loop.color = style.color;
    d.loop.rgb = style.rgb;
    // One strobe cycle per loop pass.  Never let very short loops demand
    // more than the light cadence can represent.
    d.loop.strobeHz = loopStrobeHzForLength(lengthMs);
    if (prevValue !== style.label) {
      this.emitEvent({
        type: 'loopSize', deckId: d.id, at: now, beats, value: style.label,
        color: style.color, lengthMs: Math.round(lengthMs),
      });
    }
  }

  findCue(track, positionMs, toleranceMs = 140) {
    if (!track || !Array.isArray(track.cues)) return null;
    let best = null;
    let bestDist = Infinity;
    for (const c of track.cues) {
      if (c.pad === null && c.type !== 'loop') continue; // prefer actual hot cues
      const dist = Math.abs(c.time - positionMs);
      if (dist <= toleranceMs && dist < bestDist) {
        best = c; bestDist = dist;
      }
    }
    return best;
  }

  cueTriggered(d, cue, now, source) {
    if (!cue) return;
    // A cue is a persistent short accent (about 7 beats), not just a flash.
    const bpm = num(d.status.effectiveBpm, num(d.track?.bpm, 120)) || 120;
    const duration = Math.round(clamp((60000 / bpm) * 7, 1600, 7000));
    d.flashes.push({
      kind: 'cue', color: hexToRgb(cue.color || '#ffffff'), pad: cue.pad, letter: cue.letter,
      at: now, duration, cueTime: cue.time, source,
    });
    if (d.flashes.length > 8) d.flashes.shift();
    d.performanceAt = now;
    d.lastCueAt = now;
    if (cue.loopTime) {
      d.loop.active = true;
      d.loop.since = now;
      const cBeats = cue.loopNumerator > 0 && cue.loopDenominator > 0
        ? Number(cue.loopNumerator) / Number(cue.loopDenominator) : null;
      const cStyle = loopStyleForBeats(cBeats);
      if (cStyle) {
        d.loop.beats = cBeats;
        d.loop.style = cStyle;
        d.loop.value = cStyle.label;
        d.loop.color = cStyle.color;
        d.loop.rgb = cStyle.rgb;
        d.loop.strobeHz = loopStrobeHzForLength(beatMsForLoop(cBeats, bpm));
      }
    }
    this.emitEvent({ type: 'cue', deckId: d.id, at: now, cue: { pad: cue.pad, letter: cue.letter, color: cue.color, time: cue.time, name: cue.name, source } });
  }

  emitEvent(evt) {
    const e = { seq: ++this.eventSeq, ...evt };
    this.emit('event', e);
    return e;
  }

  // --- per-frame evaluation -------------------------------------------------

  focusScore(d, anyOnAir) {
    const s = d.status || {};
    let score = 0;
    if (s.isOnAir) score += 100;
    if (s.isPlaying) score += 20;
    if (s.playState === 3 || s.playState === 4) score += 8;
    if (d.id === this.focusId) score += 1;
    if (anyOnAir) score += Math.min(5, (d.performanceAt || 0) / 1e13);
    else score += Math.min(5, (d.playStartedAt || 0) / 1e13);
    return score;
  }

  chooseFocus(now) {
    if (this.mode === 'sim') {
      this.focusId = this.simDeckId;
      return this.decks.get(this.simDeckId) || null;
    }
    const candidates = [...this.decks.values()].filter((d) => d.id !== this.simDeckId && d.track);
    const anyOnAir = candidates.some((d) => d.status.isOnAir && d.status.isPlaying);
    // Follow the deck that is actually playing / on air — not the last deck
    // where a cue was merely prepared.  This keeps a cue hit on a cued-up deck
    // from stealing the lights mid-mix.  LOCK remains a manual override.
    const pool = anyOnAir ? candidates.filter((d) => d.status.isOnAir && d.status.isPlaying) : candidates.filter((d) => d.status.isPlaying);
    let best = null;
    let bestScore = -Infinity;
    for (const d of pool.length ? pool : candidates) {
      const score = this.focusScore(d, anyOnAir);
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (best) this.focusId = best.id;
    return best;
  }

  // The show is allowed to follow two playing decks at once.  A second deck
  // only joins when it is actually playing, so a cued or paused deck never
  // tints the room.  Focus still gives us the primary deck for legacy
  // metadata, Govee, Brick LEDs and the top-level active object.
  chooseShowDecks(now) {
    if (this.mode === 'sim') {
      const sim = this.decks.get(this.simDeckId);
      return sim && sim.track ? [sim] : [];
    }
    const primary = this.chooseFocus(now);
    if (!primary || !primary.track) return primary ? [primary] : [];
    if (!primary.status.isPlaying) return [primary];
    const others = [...this.decks.values()].filter((d) => (
      d.id !== this.simDeckId && d.id !== primary.id && d.track && d.status.isPlaying
    ));
    if (!others.length) return [primary];
    const anyOnAir = !!primary.status.isOnAir || others.some((d) => d.status.isOnAir && d.status.isPlaying);
    others.sort((a, b) => this.focusScore(b, anyOnAir) - this.focusScore(a, anyOnAir));
    return [primary, others[0]];
  }

  // Two stable lane slots for the touchscreen: prefer decks that are playing
  // or on air, but include a paused/cued deck so both CDJs can be watched
  // before the mix.  Lane order is stable by physical deck id (CDJ 1 then 2).
  displayDecks() {
    if (this.mode === 'sim') {
      const sim = this.decks.get(this.simDeckId);
      return sim && sim.track ? [sim] : [];
    }
    const candidates = [...this.decks.values()].filter((d) => d.id !== this.simDeckId && d.track);
    if (!candidates.length) return [];
    const anyOnAir = candidates.some((d) => d.status.isOnAir && d.status.isPlaying);
    const chosen = candidates
      .slice()
      .sort((a, b) => this.focusScore(b, anyOnAir) - this.focusScore(a, anyOnAir))
      .slice(0, 2);
    const focus = this.focusId !== null ? this.decks.get(this.focusId) : null;
    if (focus?.track && !chosen.some((d) => d.id === focus.id)) {
      if (chosen.length < 2) chosen.push(focus);
      else chosen[chosen.length - 1] = focus;
    }
    chosen.sort((a, b) => a.id - b.id);
    return chosen;
  }

  // Two playing decks are rendered independently, then their panels and
  // musical metadata are mixed 50/50.  That keeps both tracks' beats, phrase
  // colours, loops and energy visible instead of choosing one and ignoring
  // the other deck.
  blendDeckFrames(frames) {
    if (!frames || !frames.length) return null;
    if (frames.length === 1) {
      frames[0].deckFrames = frames.map((f) => f.active).filter(Boolean);
      return frames[0];
    }
    const primary = frames[0];
    const secondary = frames[1];
    const a = primary.active || null;
    const b = secondary.active || null;
    const avgRgb = (ca, cb) => [0, 1, 2].map((i) => Math.round(clamp(
      (num(ca?.[i], 0) + num(cb?.[i], 0)) / 2, 0, 255,
    )));
    const avg01 = (va, vb) => round3(clamp((num(va, 0) + num(vb, 0)) / 2, 0, 1));
    const panels = (primary.panels || []).map((panel, index) => {
      const other = (secondary.panels || [])[index] || {};
      return { id: panel.id, color: avgRgb(panel.color, other.color) };
    });

    let active = a;
    if (a && b) {
      const eventSource = (a.loop || a.spin || a.scrub)
        ? a : ((b.loop || b.spin || b.scrub) ? b : a);
      const paletteLength = Math.max(a.palette?.length || 0, b.palette?.length || 0);
      const palette = Array.from({ length: paletteLength }, (_, i) => {
        const ca = a.palette?.[i] || a.palette?.[a.palette.length - 1] || [0, 0, 0];
        const cb = b.palette?.[i] || b.palette?.[b.palette.length - 1] || [0, 0, 0];
        return avgRgb(ca, cb);
      });
      active = {
        ...a,
        isPlaying: !!a.isPlaying || !!b.isPlaying,
        isOnAir: !!a.isOnAir || !!b.isOnAir,
        isMaster: !!a.isMaster || !!b.isMaster,
        spin: eventSource.spin,
        spinSpeed: eventSource.spinSpeed,
        scrub: eventSource.scrub,
        loop: eventSource.loop,
        loopValue: eventSource.loopValue ?? null,
        loopColor: eventSource.loopColor ?? null,
        loopBeats: eventSource.loopBeats ?? null,
        drop: !!a.drop || !!b.drop,
        energy: avg01(a.energy, b.energy),
        spectrum: {
          low: avg01(a.spectrum?.low, b.spectrum?.low),
          mid: avg01(a.spectrum?.mid, b.spectrum?.mid),
          high: avg01(a.spectrum?.high, b.spectrum?.high),
        },
        spectrumSource: 'blend',
        amplitude: avg01(a.amplitude, b.amplitude),
        amplitudeSource: 'blend',
        amplitudeOnset: avg01(a.amplitudeOnset, b.amplitudeOnset),
        onset: {
          low: avg01(a.onset?.low, b.onset?.low),
          mid: avg01(a.onset?.mid, b.onset?.mid),
          high: avg01(a.onset?.high, b.onset?.high),
        },
        palette,
        blended: true,
        deckCount: 2,
        deckIds: [a.deckId, b.deckId],
        looks: [a.look, b.look],
      };
    }

    return {
      ...primary,
      active,
      panels,
      blended: frames.length > 1,
      deckFrames: frames.map((f) => f.active).filter(Boolean),
    };
  }

  // L2: a momentary full-wall red/blue strobe.  It is applied after the normal
  // show or manual VJ frame so it works on any deck state; blackout is still
  // the hard safety override (tick() skips this while blackout is active).
  applyStrobe(frame, now) {
    if (!frame) return frame;
    const phase = Math.floor(now / 33) % 2;
    const color = phase ? [255, 0, 0] : [0, 0, 255];
    const panels = (frame.panels || []).map((panel) => ({ id: panel.id, color: color.slice() }));
    const out = { ...frame, panels, strobe: true, strobePhase: phase };
    if (frame.active) {
      out.active = {
        ...frame.active,
        strobe: true,
        palette: [[255, 0, 0], [0, 0, 255], [255, 0, 0], [0, 0, 255]],
      };
    }
    return out;
  }

  positionNow(d, now) {
    if (d.position.valid && now - d.position.at < 600) {
      const rate = d.status.isPlaying ? d.position.velocity : 0;
      return Math.max(0, d.position.pos + (now - d.position.at) * rate);
    }
    const a = d.fallback.anchor;
    if (a && d.track) {
      const rate = d.status.isPlaying ? (a.velocity || 1) : 0;
      return Math.max(0, a.pos + (now - a.at) * rate);
    }
    return d.position.pos || 0;
  }

  beatInfo(d, pos, now) {
    const track = d.track;
    const grid = track?.beatGrid || [];
    if (grid.length) {
      const b = beatAt(grid, pos);
      if (b.index < 0) {
        return { index: -1, phase: 0, count: grid[0]?.count || 1, bpm: track.bpm || grid[0]?.bpm || 120, interval: 60000 / (track.bpm || 120) };
      }
      return { index: b.index, phase: b.phase, count: b.entry.count || 1, bpm: b.entry.bpm || track.bpm || 120, interval: b.interval };
    }
    const bpm = d.status.effectiveBpm || track?.bpm || 120;
    const beats = (pos / 1000) * bpm / 60;
    return { index: Math.floor(beats), phase: beats - Math.floor(beats), count: (Math.floor(beats) % 4) + 1, bpm, interval: 60000 / bpm };
  }

  phraseInfo(d, pos) {
    const st = d.track?.structure;
    const phrases = st?.phrases || [];
    const grid = d.track?.beatGrid || [];
    const beatMs = 60000 / (num(d.track?.bpm, 120) || 120);
    if (!phrases.length) {
      const duration = num(d.track?.durationMs, 0);
      const progress = duration > 0 ? clamp(pos / duration, 0, 1) : 0;
      return {
        index: -1, type: 'Track', energy: PHRASE_ENERGY.Track, fill: false, fillInBeats: null,
        fillProgress: 0, progress, startMs: 0, endMs: duration, phrase: null, section: 'Track',
      };
    }
    let cur = phrases[0];
    for (const p of phrases) {
      const t = beatToMs(grid, p.beat);
      if (t !== null && t <= pos) cur = p; else if (t !== null && t > pos) break;
    }
    const idx = phrases.indexOf(cur);
    let startMs = beatToMs(grid, cur.beat);
    if (startMs === null) startMs = 0;
    const next = phrases[idx + 1];
    let endMs = next ? beatToMs(grid, next.beat) : null;
    if (endMs === null && st?.endBeat) endMs = beatToMs(grid, st.endBeat);
    if (endMs === null) endMs = num(d.track?.durationMs, startMs + beatMs * 32);
    if (!(endMs > startMs)) endMs = Math.max(startMs + beatMs, num(d.track?.durationMs, startMs + beatMs * 8));
    const progress = clamp((pos - startMs) / Math.max(1, endMs - startMs), 0, 1);

    let fillInBeats = null;
    let fillProgress = 0;
    if (cur.fill) {
      if (cur.fillBeat !== null && cur.fillBeat !== undefined) {
        const fillMs = beatToMs(grid, cur.fillBeat);
        if (fillMs !== null) {
          fillInBeats = (fillMs - pos) / beatMs;
          fillProgress = clamp(1 - fillInBeats / 8, 0, 1);
          if (fillInBeats <= 0) fillProgress = 1;
        } else {
          fillProgress = 0.4 + 0.4 * progress;
        }
      } else {
        fillProgress = 0.35 + 0.5 * progress;
      }
    }

    const base = PHRASE_ENERGY[cur.type] ?? PHRASE_ENERGY.Track;
    const mood = MOOD_ENERGY[st?.mood] || 1;
    const kind = sectionKeyOf(cur.type);
    let energy = base;
    switch (kind) {
      case 'Intro': energy = base + 0.08 * progress; break;
      case 'Up': energy = base + 0.16 * progress + 0.12 * fillProgress; break;
      case 'Chorus': energy = base + 0.03 * progress; break;
      case 'Down': energy = base - 0.10 * progress; break;
      case 'Bridge': energy = base + 0.05 * Math.sin(progress * Math.PI); break;
      case 'Verse': energy = base + 0.06 * progress; break;
      case 'Outro': energy = base * (1 - 0.45 * progress); break;
      default: break;
    }
    energy = clamp(energy * mood, 0.08, 1);

    return {
      index: idx, type: cur.type, phrase: cur, energy,
      fill: !!cur.fill, fillInBeats, fillProgress,
      progress, startMs, endMs, section: kind,
    };
  }

  updatePhrase(d, pos, now) {
    const info = this.phraseInfo(d, pos);
    const prev = d.phrase;
    if (prev.index !== info.index) {
      d.phrase = { index: info.index, type: info.type, changedAt: now, energy: info.energy };
      if (prev.index !== -1) {
        // Every phrase-index change is reported, including same-type
        // transitions (e.g. Verse 1 -> Verse 2).
        this.emitEvent({ type: 'phrase', deckId: d.id, at: now, phrase: { type: info.type, index: info.index, energy: info.energy } });
        if (info.type === 'Chorus' && prev.type !== 'Chorus') {
          // Only entering Chorus is a drop. Other section changes are handled
          // by the choreography (build-up, de-escalation, drift, fade).
          const dropColor = d.palette?.[3] || d.palette?.[0] || [255, 255, 255];
          d.dropFlash = { at: now, duration: 1400, color: dropColor, kind: 'drop' };
          d.dropHold = { at: now, duration: 5200, color: dropColor };
          d.performanceAt = now;
          this.emitEvent({ type: 'drop', deckId: d.id, at: now, phrase: info.type });
        } else if ((info.type === 'Down' || info.type === 'Bridge' || info.type === 'Outro') && prev.type !== info.type) {
          d.dropFlash = { at: now, duration: 520, color: d.palette?.[2] || [120, 120, 255], kind: 'dim' };
        }
      }
    } else {
      d.phrase.energy = info.energy;
    }
    return info;
  }

  // Sampled low/mid/high bands, lightly smoothed. Uses high-resolution
  // spectrumHd when available, then the 900-point spectrum, then waveform,
  // then section energy. Also detects analysis-driven band onsets near the
  // playhead so hits follow the song's actual transients, not just the beat
  // grid.
  audioNow(d, pos, energy, now) {
    const track = d.track;
    const picked = pickSpectrumSource(track);
    let target = null;
    let rawOnset = { low: 0, mid: 0, high: 0 };
    // The overview waveform (the 900-point amplitude envelope) is always
    // sampled.  It is not merely a fallback for missing spectrum data: the
    // pattern scheduler and new amplitude families use this actual waveform
    // level even when high-resolution PWV7 bands are present.
    const waveNow = sampleWaveformAt(track, pos);
    let waveOnsetRaw = 0;
    if (waveNow !== null) {
      const earlier = sampleWaveformAt(track, Math.max(0, num(pos, 0) - 220));
      if (earlier !== null) waveOnsetRaw = clamp((waveNow - earlier) * 3.0, 0, 1);
    }
    if (picked) {
      const duration = num(track?.durationMs, 0);
      const frac = duration > 0 ? clamp(num(pos, 0) / duration, 0, 1) : 0;
      const sp = picked.bands;
      const low = sampleSpectrumBand(sp.low, frac);
      const mid = sampleSpectrumBand(sp.mid, frac);
      const high = sampleSpectrumBand(sp.high, frac);
      if (low !== null || mid !== null || high !== null) {
        target = {
          low: low ?? mid ?? high ?? 0,
          mid: mid ?? low ?? high ?? 0,
          high: high ?? mid ?? low ?? 0,
          source: picked.source,
        };
        rawOnset = {
          low: bandOnsetAt(sp.low, track, pos).onset,
          mid: bandOnsetAt(sp.mid, track, pos).onset,
          high: bandOnsetAt(sp.high, track, pos).onset,
        };
      }
    }
    if (!target) {
      const wave = sampleWaveformAt(track, pos);
      const e = clamp(num(energy, 0.55), 0, 1);
      if (wave !== null) {
        target = {
          low: clamp(0.22 + wave * 0.55 + e * 0.12, 0, 1),
          mid: clamp(0.18 + wave * 0.5 + e * 0.16, 0, 1),
          high: clamp(0.12 + wave * wave * 0.55 + e * 0.14, 0, 1),
          source: 'waveform',
        };
      } else {
        target = {
          low: clamp(0.24 + e * 0.55, 0, 1),
          mid: clamp(0.2 + e * 0.45, 0, 1),
          high: clamp(0.15 + e * 0.35, 0, 1),
          source: 'energy',
        };
      }
    }
    const prev = d.audio || {};
    const dt = Number.isFinite(prev.at) ? Math.max(0, (num(now, 0) - prev.at) / 1000) : 0.1;
    const smoothDt = clamp(dt > 0 ? dt : 0.1, 0.02, 0.5);
    const k = prev.initialized ? 1 - Math.exp(-smoothDt * 4.5) : 1;
    const low = clamp(lerp(num(prev.low, target.low), target.low, k), 0, 1);
    const mid = clamp(lerp(num(prev.mid, target.mid), target.mid, k), 0, 1);
    const high = clamp(lerp(num(prev.high, target.high), target.high, k), 0, 1);
    // Peak-hold envelopes with different decay times: kicks ring a little
    // longer, high-frequency hits are sharper.
    const onsetLow = Math.max(rawOnset.low, num(prev.onsetLow, 0) * Math.exp(-smoothDt / 0.24));
    const onsetMid = Math.max(rawOnset.mid, num(prev.onsetMid, 0) * Math.exp(-smoothDt / 0.17));
    const onsetHigh = Math.max(rawOnset.high, num(prev.onsetHigh, 0) * Math.exp(-smoothDt / 0.11));
    const fallbackAmp = clamp(num(energy, 0.55), 0, 1);
    const ampTarget = waveNow !== null ? waveNow : fallbackAmp;
    const prevAmp = Number.isFinite(Number(prev.amplitude)) ? Number(prev.amplitude) : null;
    const amplitude = clamp(lerp(prevAmp ?? ampTarget, ampTarget, k), 0, 1);
    const amplitudeOnset = Math.max(
      waveOnsetRaw,
      num(prev.amplitudeOnset, 0) * Math.exp(-smoothDt / 0.22),
    );
    d.audio = {
      low, mid, high, at: now, source: target.source, initialized: true,
      onsetLow, onsetMid, onsetHigh,
      amplitude, amplitudeOnset,
      amplitudeSource: waveNow !== null ? 'waveform' : 'energy',
    };
    return d.audio;
  }

  tick(now = Date.now()) {
    this.lastTick = now;
    let frame;
    if (this.manualActive(now)) {
      frame = this.renderManual(now);
    } else {
      this.manual.active = false;
      this.manual.lastAt = now;
      const decks = this.chooseShowDecks(now);
      if (!decks.length) {
        frame = this.idleFrame(now);
      } else {
        const frames = decks.map((d) => this.renderDeck(d, now));
        frame = frames.length > 1 ? this.blendDeckFrames(frames) : frames[0];
        frame.deckFrames = frames.map((f) => f.active).filter(Boolean);
      }
    }
    // L2 strobe overrides the normal show and manual VJ, and also takes over a
    // white wash while held.  Blackout remains the highest priority.
    if (this.strobeActive && !this.settings.blackout) {
      frame = this.applyStrobe(frame, now);
    }
    this.currentFrame = frame;
    return frame;
  }

  renderDeck(d, now) {
    this.updateTheme(d, now);
    const pos = this.positionNow(d, now);
    const beat = this.beatInfo(d, pos, now);
    // Do not emit section/drop transitions while the platter is moving
    // backwards or scrubbing; a spinback briefly crosses phrase boundaries in
    // both directions and would otherwise spam the show.
    const phrase = (d.spin.active || d.scrub.active)
      ? this.phraseInfo(d, pos)
      : this.updatePhrase(d, pos, now);
    const track = d.track;
    const s = d.status;
    const paletteMix = smoothstep(0, 1, clamp((now - d.paletteAt) / 650));

    const flashes = [];
    d.flashes = d.flashes.filter((f) => now - f.at < f.duration);
    for (const f of d.flashes) {
      flashes.push({ kind: f.kind, color: f.color, age: (now - f.at) / 1000, duration: f.duration / 1000 });
    }
    if (d.dropFlash) {
      const age = (now - d.dropFlash.at) / 1000;
      if (age < d.dropFlash.duration / 1000) flashes.push({ kind: d.dropFlash.kind, color: d.dropFlash.color, age, duration: d.dropFlash.duration / 1000 });
      else d.dropFlash = null;
    }

    const playing = !!s.isPlaying;
    const active = this.settings.blackout ? false : true;
    const paused = !playing && s.playState !== 0 && s.playState !== 9;
    const idle = s.playState === 0 || s.trackId === 0;
    const intensity = clamp(num(this.settings.intensity, 0.7), 0, 1);
    const brightness = clamp(num(this.settings.brightness, 0.82), 0, 1);
    const energyRaw = clamp(num(phrase.energy, 0.55), 0, 1);
    const energy = active ? clamp(lerp(0.3, energyRaw, 0.55 + intensity * 0.45), 0, 1) : 0;

    const spec = this.audioNow(d, pos, energyRaw, now);
    const onsetLow = clamp(num(spec.onsetLow, 0), 0, 1);
    const onsetMid = clamp(num(spec.onsetMid, 0), 0, 1);
    const onsetHigh = clamp(num(spec.onsetHigh, 0), 0, 1);
    const progress = clamp(num(phrase.progress, 0), 0, 1);
    const fillRamp = clamp(num(phrase.fillProgress, 0), 0, 1);
    const audioEnergy = clamp(
      num(spec.low, 0) * 0.5 + num(spec.mid, 0) * 0.35 + num(spec.high, 0) * 0.15, 0, 1,
    );
    const palette = this.sectionPalette(d, phrase, audioEnergy);
    const secKey = sectionKeyOf(phrase.type);
    const style = SECTION_STYLE[secKey] || SECTION_STYLE.Track;
    let sectionMotion = style.motion;
    let sectionLum = style.lum;
    let hueShift = style.hue;
    switch (secKey) {
      case 'Intro':
        sectionMotion = 0.42 + 0.55 * progress;
        sectionLum = 0.68 + 0.3 * progress;
        hueShift = -10 + 6 * progress;
        break;
      case 'Up':
        // Build-up: the chase accelerates and the frame brightens with
        // phrase progress, then tighter still as the fill approaches.
        sectionMotion = 0.65 + 0.85 * progress + 0.45 * fillRamp;
        sectionLum = 0.7 + 0.3 * progress + 0.16 * fillRamp;
        hueShift = 8 + 16 * progress + 8 * fillRamp;
        break;
      case 'Chorus':
        sectionMotion = 1.18 + 0.1 * spec.low;
        sectionLum = 1.05 + 0.05 * spec.low;
        hueShift = 16;
        break;
      case 'Down':
        sectionMotion = 1.02 - 0.38 * progress;
        sectionLum = 1.0 - 0.3 * progress;
        hueShift = -16 - 8 * progress;
        break;
      case 'Bridge': {
        const b = Math.sin(progress * Math.PI);
        sectionMotion = 0.75 + 0.15 * b;
        sectionLum = 0.82 + 0.08 * b;
        hueShift = 4 + 8 * b;
        break;
      }
      case 'Verse':
        sectionMotion = 0.88 + 0.16 * progress;
        sectionLum = 0.86 + 0.12 * progress;
        hueShift = -4;
        break;
      case 'Outro':
        sectionMotion = 0.92 - 0.6 * progress;
        sectionLum = 1.0 - 0.58 * progress;
        hueShift = -12 - 8 * progress;
        break;
      default:
        break;
    }

    // Palette crossfade, then section colour transformation, then the drop
    // hold's elevated alternate palette.
    let cross = palette.map((c, i) => {
      const prev = d.palettePrev && d.palettePrev[i];
      return prev ? mixRgb(prev, c, paletteMix) : c;
    });
    if (!cross.length) cross = [WHITE];
    while (cross.length < 4) cross.push(cross[cross.length - 1]);
    const ordered = style.order.map((idx) => cross[idx % cross.length] || cross[0]);
    let colors = Math.abs(hueShift) > 0.01 ? ordered.map((c) => shiftHue(c, hueShift)) : ordered;

    let dropAmt = 0;
    if (d.dropHold) {
      const age = (now - d.dropHold.at) / 1000;
      const dur = Math.max(0.001, d.dropHold.duration / 1000);
      if (age >= dur) {
        d.dropHold = null;
      } else {
        const p = clamp(age / dur, 0, 1);
        dropAmt = 1 - smoothstep(0.72, 1, p);
        dropAmt *= 0.94 + 0.06 * Math.sin(now / 1000 * 5);
        const alt = alternatePalette(colors);
        colors = colors.map((c, i) => mixRgb(c, alt[i], 0.9 * dropAmt));
      }
    }

    if (!d.baseLook) this.pickLook(d, now);
    const lookName = patternForDeck(d, phrase, energyRaw, beat, audioEnergy, spec);
    if (d.look !== lookName) { d.look = lookName; d.lookAt = now; }
    const lookCfg = LOOKS[lookName] || LOOKS.ripple;
    const lookRender = LOOK_RENDER[lookName] || lookRipple;
    const motionSetting = clamp(num(this.settings.motion, 1), 0, 3);
    const themeMotion = THEMES[d.paletteTheme]?.motion || 1;
    const motion = motionSetting * themeMotion * sectionMotion * (lookCfg.motion || 1);

    const t = now / 1000;
    const songT = pos / 1000;
    const beatPhase = clamp(num(beat.phase, 0), 0, 1);
    const beatPulse = Math.pow(1 - beatPhase, 2.6);
    const barDown = beat.count === 1;
    const spinAmount = d.spin.active ? clamp((d.spin.speed - 0.12) / 1.2, 0.2, 1.6) : 0;
    const loopPulse = d.loop.active ? 0.5 + 0.5 * Math.sin(t * 7 + beatPhase * 6) : 0;
    const idleEnergy = idle ? 0.18 : paused ? 0.28 : energy;

    // extControl applies a transition in 100 ms units.  A fixed 100 ms fade
    // is the largest avoidable latency in the live show, so let the engine's
    // own frame-to-frame smoothing handle the look and send crisp updates.
    const transition = 0;

    const frame = {
      at: now,
      transition,
      whiteout: this.whiteout,
      active: {
        deckId: d.id,
        trackId: track.id ?? null,
        title: track.title,
        artist: track.artist,
        positionMs: Math.round(pos),
        durationMs: track.durationMs,
        bpm: s.effectiveBpm || track.bpm,
        beat: beat.index + 1,
        beatPhase: beat.phase,
        beatInBar: beat.count,
        phrase: phrase.type,
        phraseIndex: phrase.index,
        phraseFill: phrase.fill,
        fillInBeats: phrase.fillInBeats,
        fillProgress: phrase.fillProgress ?? 0,
        phraseProgress: progress,
        energy: energyRaw,
        playState: s.playState,
        isPlaying: playing,
        isOnAir: s.isOnAir,
        isMaster: s.isMaster,
        spin: d.spin.active,
        spinSpeed: d.spin.speed,
        scrub: d.scrub.active,
        loop: d.loop.active,
        loopValue: d.loop.active ? (d.loop.value || null) : null,
        loopColor: d.loop.active ? (d.loop.color || null) : null,
        loopBeats: d.loop.active ? d.loop.beats : null,
        mode: this.mode,
        whiteout: this.whiteout,
        look: lookName,
        baseLook: d.baseLook || lookName,
        drop: dropAmt > 0,
        spectrum: { low: round3(spec.low), mid: round3(spec.mid), high: round3(spec.high) },
        spectrumSource: spec.source,
        amplitude: round3(spec.amplitude),
        amplitudeSource: spec.amplitudeSource || 'energy',
        amplitudeOnset: round3(spec.amplitudeOnset || 0),
        onset: {
          low: round3(onsetLow), mid: round3(onsetMid), high: round3(onsetHigh),
        },
        palette: colors.map((c) => [
          Math.round(clamp(c[0] || 0, 0, 255)),
          Math.round(clamp(c[1] || 0, 0, 255)),
          Math.round(clamp(c[2] || 0, 0, 255)),
        ]),
      },
      panels: [],
    };

    // Spatial render.
    const brightnessFactor = 0.45 + 0.55 * brightness;
    const groupPalettes = new Map();
    const paletteForGroup = (g) => {
      if (!groupPalettes.has(g)) {
        // Controllers are coherent internally but phase/hue shifted from one
        // another; a single-controller layout keeps the exact track palette.
        const hue = (g % 6) * 26;
        groupPalettes.set(g, hue ? colors.map((c) => shiftHue(c, hue)) : colors);
      }
      return groupPalettes.get(g);
    };
    const seedPhase = d.lookSeed * Math.PI * 2;

    for (let i = 0; i < this.layout.panels.length; i++) {
      const p = this.layout.panels[i];
      if (!active) {
        frame.panels.push({ id: p.id, color: [0, 0, 0] });
        continue;
      }
      // R2 white wash is a hard performance override: no look, spin, loop or
      // cue overlay may tint it.  Blackout still wins because active is false
      // above.  Toggling whiteout off resumes the normal frame immediately.
      if (this.whiteout) {
        frame.panels.push({ id: p.id, color: [255, 255, 255] });
        continue;
      }
      if (brightness <= 0) {
        frame.panels.push({ id: p.id, color: [0, 0, 0] });
        continue;
      }
      const globalX = num(p.x, 0);
      const globalY = num(p.y, 0);
      // Multi-controller layouts carry controller-local X/Y; fall back to the
      // global coordinates for single-controller/demo layouts.
      const localX = p.localX !== undefined && p.localX !== null && Number.isFinite(Number(p.localX))
        ? Number(p.localX) : globalX;
      const localY = p.localY !== undefined && p.localY !== null && Number.isFinite(Number(p.localY))
        ? Number(p.localY) : globalY;
      const x = localX;
      const y = localY;
      const r = Number.isFinite(p.radius) ? p.radius : Math.hypot(x, y);
      const a = Number.isFinite(p.angle) ? p.angle : Math.atan2(y, x);
      const g = panelGroupIndex(p, i, this.layout);
      const pal = paletteForGroup(g);
      const groupPhase = g * 1.7;
      const render = lookRender({
        r, a, x, y, g,
        groupPhase,
        seedPhase,
        colors: pal,
        songT, t, motion,
        beatPhase, beatPulse, beatCount: beat.count, bpm: beat.bpm,
        low: spec.low, mid: spec.mid, high: spec.high,
        onsetLow, onsetMid, onsetHigh,
        amplitude: clamp(num(spec.amplitude, audioEnergy), 0, 1),
        amplitudeOnset: clamp(num(spec.amplitudeOnset, 0), 0, 1),
        energy,
        section: phrase.type, progress, fillRamp,
      });
      let col = render && Array.isArray(render.color) ? render.color : pal[0];
      let lum = render && Number.isFinite(render.lum) ? render.lum : 0.5;

      // Section-specific secondary motion. The look family stays constant per
      // track, but the choreography is visibly realized for every look.
      if (secKey === 'Intro') {
        // Slow bloom: a gentle centre glow opens with phrase progress.
        const bloom = Math.exp(-r * r * 2.6) * (0.35 + 0.65 * progress)
          * (0.75 + 0.25 * Math.sin(songT * 0.6 + seedPhase));
        col = mixRgb(col, pal[1], clamp(0.22 * bloom));
        lum += 0.14 * bloom;
      } else if (secKey === 'Up') {
        // Build-up: a chase front accelerates with phrase progress and fill.
        const chaseFront = r * 8 - songT * (0.8 + 3.2 * progress + 2.0 * fillRamp);
        const chase = 0.5 + 0.5 * Math.sin(chaseFront + beatPhase * 1.3 + groupPhase);
        const build = 0.4 + 0.6 * progress;
        col = mixRgb(col, pal[3], clamp(0.16 * chase * build));
        lum += 0.08 * chase * build;
      } else if (secKey === 'Bridge') {
        // Drift: a slow, wide wave that wanders across the cluster.
        const drift = 0.5 + 0.5 * Math.sin(a * 1.4 + r * 2.6 + songT * 0.2 * motion + seedPhase);
        col = mixRgb(col, pal[1], clamp(0.12 * drift));
        lum += 0.04 * drift;
      } else if (secKey === 'Verse') {
        // Groove: a beat-locked lane accent on top of whatever the look does.
        const groove = 0.5 + 0.5 * Math.sin(a * 4 + r * 5 + beatPhase * Math.PI * 2 + groupPhase);
        col = mixRgb(col, pal[2], clamp(0.1 * groove));
        lum += 0.05 * groove * (0.5 + 0.5 * energy);
      }

      // The actual overview-waveform amplitude is layered into every look,
      // not only the amplitude-native families.  It drives a travelling
      // luminance/colour contour (low frequencies still supply kick accents).
      const ampN = clamp(num(spec.amplitude, audioEnergy), 0, 1);
      const ampOnsetN = clamp(num(spec.amplitudeOnset, 0), 0, 1);
      if (ampN > 0.01) {
        const ampContour = 0.5 + 0.5 * Math.sin(
          y * 7.5 + x * 2.4 - songT * (1.2 + 1.3 * ampN) * motion + groupPhase * 0.4 + seedPhase * 0.2,
        );
        const ampAmt = 0.05 + 0.15 * ampN;
        col = mixRgb(col, pal[1], clamp(ampAmt * ampContour));
        lum += 0.055 * ampN * ampContour;
        if (ampOnsetN > 0.02) {
          const edge = Math.exp(-Math.pow((ampContour - 0.5) * 4, 2));
          col = mixRgb(col, mixRgb(pal[3], WHITE, 0.25), clamp(0.11 * ampOnsetN * edge));
          lum += 0.09 * ampOnsetN * edge;
        }
      }

      // Layered y-axis sweep: every look gets vertical movement, with the
      // sweep accelerating in build-ups and drops. Kept subtle so the base
      // pattern stays readable.
      const layerSpeed = (0.55 + 0.9 * energy
        + (secKey === 'Up' ? 0.9 * progress + 0.6 * fillRamp : 0)
        + (secKey === 'Chorus' ? 0.6 : 0)) * motion;
      const sweepLayer = 0.5 + 0.5 * Math.sin(
        y * 6.0 - songT * layerSpeed + beatPhase * 1.2 + groupPhase * 0.6 + seedPhase * 0.25,
      );
      const layerAmt = 0.035 + 0.055 * energy + (secKey === 'Chorus' ? 0.025 : 0) + 0.03 * spec.high;
      col = mixRgb(col, pal[1], clamp(layerAmt * sweepLayer));
      lum += layerAmt * 0.9 * sweepLayer;

      // Analysis-driven transient accents. Kick/low onsets hit the core, mid
      // onsets send a wave through the vertical axis, high onsets add outer
      // sparkle and a shutter flash. Palette colours and hue dominate; this
      // never becomes a full-frame white beat flash.
      if (onsetLow > 0.02) {
        const kickCore = Math.exp(-r * r * 2.8);
        col = mixRgb(col, pal[3], clamp(0.34 * onsetLow * kickCore));
        lum += 0.28 * onsetLow * (0.25 + 0.75 * kickCore);
      }
      if (onsetMid > 0.02) {
        const midWave = 0.5 + 0.5 * Math.sin(
          y * 7.5 - songT * (2.4 + 2.0 * onsetMid) + a * 0.8 + groupPhase * 0.5 + seedPhase * 0.2,
        );
        col = mixRgb(col, pal[2], clamp(0.16 * onsetMid * midWave));
        lum += 0.12 * onsetMid * midWave;
      }
      if (onsetHigh > 0.02) {
        const outer = smoothstep(0.35, 1.15, r);
        const bars = 0.5 + 0.5 * Math.cos(y * 13 + x * 4 + songT * (6 + 4 * onsetHigh));
        const sparkle = Math.pow(0.5 + 0.5 * Math.sin(x * 11 + y * 17 + songT * 9 + groupPhase), 4);
        col = mixRgb(col, mixRgb(pal[1], WHITE, 0.3), clamp(0.2 * onsetHigh * (outer * 0.7 + bars * 0.5)));
        col = mixRgb(col, WHITE, clamp(0.12 * onsetHigh * sparkle * outer));
        lum += 0.22 * onsetHigh * outer * (0.4 + 0.6 * bars) + 0.08 * onsetHigh * sparkle;
      }

      lum *= sectionLum * brightnessFactor;
      lum *= 0.94 + 0.08 * spec.low + 0.04 * spec.mid + 0.03 * spec.high;
      if (dropAmt > 0) lum *= 1 + 0.16 * dropAmt;

      // Punch adds a deliberate, small downbeat accent. Beat is otherwise a
      // movement/accent modulator inside each look, never the whole show.
      if (this.settings.punch && playing) {
        const accent = beatPulse * (barDown ? 0.12 : 0.045) * (0.5 + 0.5 * energy);
        col = mixRgb(col, WHITE, clamp(accent));
        lum += beatPulse * (barDown ? 0.06 : 0.02) * (0.5 + 0.5 * energy);
      }

      // Spinback / reverse: a hard multicolour strobe. Each 100 ms frame
      // advances the colour sequence; vertical bands and controller groups
      // shift phase so the whole wall flashes several colours at once.
      if (d.spin.active) {
        const spinStep = Math.floor((now - d.spin.startedAt) / 100);
        const band = Math.floor(clamp((y + 1) * 0.5, 0, 0.999) * 4);
        const seq = SPIN_STROBE_COLORS;
        col = seq[mod(spinStep + band + g * 2, seq.length)];
        lum = Math.max(lum * 0.2, 0.94 * brightnessFactor);
      }
      if (d.scrub.active) {
        const stripes = 0.5 + 0.5 * Math.sin(a * 3.2 + t * 14 + r * 7);
        col = mixRgb(col, WHITE, 0.18);
        lum *= 0.68 + 0.55 * stripes;
      }
      if (d.loop.active && d.loop.style) {
        // Slip/regular loop strobe. The colour is unique to the loop value
        // (1/8, 1/4, 1/3, 1/2, 3/4, 1, 2, 4, 8 …) and the strobe rate follows
        // the loop length, so short loops flash fast and long loops slower.
        const periodMs = 1000 / Math.max(1.5, d.loop.strobeHz || 1.5);
        // Re-sync on every playhead wrap rather than free-running from loop
        // start, so the flash stays on the audible loop even after the first
        // pass and after a loop-size change.
        const anchor = d.loop.lastWrapAt || d.loop.since;
        const strobeOn = mod(now - anchor, periodMs) < periodMs * 0.5;
        const styleRgb = d.loop.rgb || [255, 255, 255];
        if (strobeOn) {
          // A moving accent keeps the strobe alive across the 76 panels.
          const accent = 0.5 + 0.5 * Math.sin(y * 5 + x * 3 + (now - d.loop.since) / 45);
          col = mixRgb(styleRgb, WHITE, clamp(0.08 + 0.16 * accent));
          lum = Math.max(lum * 0.15, (0.88 + 0.12 * accent) * brightnessFactor);
        } else {
          col = mixRgb(styleRgb, [0, 0, 0], 0.88);
          lum = Math.max(lum * 0.1, 0.1 * brightnessFactor);
        }
      } else if (d.loop.active) {
        const ring = Math.exp(-Math.pow((r - 0.75) * 6, 2));
        col = mixRgb(col, mixRgb(pal[3], WHITE, 0.3), clamp(0.22 + 0.26 * loopPulse));
        lum += 0.24 * ring * loopPulse;
      }

      // Immediate event overlays.
      for (const f of flashes) {
        if (f.kind === 'cue') {
          const remain = 1 - clamp(f.age / Math.max(0.001, f.duration));
          const attack = clamp(f.age / 0.05);
          const sharp = Math.exp(-f.age * 5);
          const front = Math.exp(-Math.pow((r - clamp(f.age * 1.4, 0, 1.4)) * 3, 2));
          const amt = attack * (0.18 + 0.55 * remain + 0.25 * sharp + 0.12 * front);
          col = mixRgb(col, f.color, clamp(amt * 0.8, 0, 0.9));
          col = mixRgb(col, WHITE, clamp(0.1 * sharp * attack));
          lum += 0.28 * remain * attack + 0.2 * sharp * attack + 0.1 * front * remain;
        } else if (f.kind === 'drop') {
          const remain = 1 - clamp(f.age / Math.max(0.001, f.duration));
          const sharp = Math.exp(-f.age * 4.5);
          const sweep = 0.5 + 0.5 * Math.sin(a * 2.5 + r * 7 - f.age * 10 + seedPhase);
          const amt = clamp(0.35 * sharp + 0.18 * remain * sweep);
          col = mixRgb(col, f.color, clamp(amt * 0.8));
          col = mixRgb(col, WHITE, clamp(0.18 * sharp + 0.06 * remain));
          lum += 0.5 * sharp + 0.12 * remain * sweep;
        } else if (f.kind === 'jump') {
          const amt = Math.exp(-f.age * 9);
          col = mixRgb(col, WHITE, clamp(0.3 * amt));
          col = mixRgb(col, f.color, clamp(0.22 * amt));
          lum += 0.22 * amt;
        } else if (f.kind === 'dim') {
          const remain = 1 - clamp(f.age / Math.max(0.001, f.duration));
          lum *= 1 - 0.18 * remain;
        }
      }

      if (paused) lum *= 0.58;
      if (idle) lum *= 0.45;
      if (!Number.isFinite(lum)) lum = 0.08;
      lum = Math.max(0.06, lum);
      const safeCol = [
        Number.isFinite(col?.[0]) ? col[0] : 0,
        Number.isFinite(col?.[1]) ? col[1] : 0,
        Number.isFinite(col?.[2]) ? col[2] : 0,
      ];
      frame.panels.push({
        id: p.id,
        color: [
          Math.round(clamp(safeCol[0] * lum, 0, 255)),
          Math.round(clamp(safeCol[1] * lum, 0, 255)),
          Math.round(clamp(safeCol[2] * lum, 0, 255)),
        ],
      });
    }

    return frame;
  }

  renderManual(now) {
    const input = this.manualInput;
    const targetX = clamp(num(input.x, 0), -1, 1);
    const targetY = clamp(num(input.y, 0), -1, 1);
    const settings = this.settings;
    const brightness = clamp(num(settings.brightness, 0.82), 0, 1);
    const energy = clamp(num(settings.intensity, 0.7), 0, 1);
    const motionSetting = clamp(num(settings.motion, 1), 0, 3);

    let dt = 0;
    if (!this.manual.active) {
      // Start exactly at the stick position on the first active frame; a
      // smoothing ramp from zero would blunt the first twist of the stick.
      this.manual.x = targetX;
      this.manual.y = targetY;
      this.manual.active = true;
    } else {
      dt = clamp((now - this.manual.lastAt) / 1000, 0, 0.15);
      const alpha = 1 - Math.exp(-dt * 14);
      this.manual.x += (targetX - this.manual.x) * alpha;
      this.manual.y += (targetY - this.manual.y) * alpha;
    }
    this.manual.lastAt = now;

    const mag = Math.hypot(this.manual.x, this.manual.y);
    const speed = clamp(mag, 0, 1);
    // Joystick Y is negative up, while the Nanoleaf layout has +Y up.  Flip
    // it here so the colour flow moves the same way the stick is pushed.
    const dirX = mag > 0.001 ? this.manual.x / mag : 0;
    const dirY = mag > 0.001 ? -this.manual.y / mag : 0;

    const rate = 0.7 + 0.3 * motionSetting;
    this.manual.phase = mod(this.manual.phase + dt * (0.12 + 0.62 * speed) * rate, 1);
    this.manual.clock += dt * (0.35 + 1.4 * speed) * rate;
    this.manual.travel += dt * (0.22 + 0.9 * speed) * rate;

    const lookIndex = Math.floor(this.manual.travel / MANUAL_LOOK_SECONDS) % LOOK_NAMES.length;
    const lookName = LOOK_NAMES[(lookIndex + LOOK_NAMES.length) % LOOK_NAMES.length] || 'ripple';
    this.manual.look = lookName;
    const lookCfg = LOOKS[lookName] || LOOKS.ripple;
    const lookRender = LOOK_RENDER[lookName] || lookRipple;
    const motion = clamp((0.55 + 1.05 * speed + 0.3 * motionSetting) * (lookCfg.motion || 1), 0.2, 3);

    const rainbow = [0, 0.25, 0.5, 0.75].map((offset) => hslToRgb([
      mod(this.manual.phase + offset, 1), 0.9, 0.56,
    ]));
    const energyLevel = clamp(0.25 + 0.55 * energy + 0.2 * speed, 0, 1);
    const beatPhase = mod(this.manual.clock, 1);
    const beatPulse = 0.35 + 0.45 * energy;

    const frame = {
      at: now,
      transition: 0,
      whiteout: this.whiteout,
      active: null,
      manual: {
        active: true,
        look: lookName,
        x: round3(this.manual.x),
        y: round3(this.manual.y),
        speed: round3(speed),
        phase: round3(this.manual.phase),
        energy: round3(energy),
        palette: rainbow.map((c) => c.map((v) => Math.round(clamp(v, 0, 255)))),
      },
      panels: [],
    };

    const brightnessFactor = 0.45 + 0.55 * brightness;
    for (let i = 0; i < this.layout.panels.length; i++) {
      const p = this.layout.panels[i];
      const x = num(p.x, 0);
      const y = num(p.y, 0);
      const r = Math.hypot(x, y);
      const a = Math.atan2(y, x);
      const g = panelGroupIndex(p, i, this.layout);
      const flow = x * dirX + y * dirY;
      const localHue = mod(this.manual.phase - flow * 0.34, 1);
      const colors = [-0.11, -0.035, 0.035, 0.11].map((offset) => hslToRgb([
        mod(localHue + offset, 1), 0.9, 0.56,
      ]));
      const render = lookRender({
        r, a, x, y, g,
        groupPhase: 0,
        seedPhase: 0.37,
        colors,
        songT: this.manual.clock,
        t: now / 1000,
        motion,
        beatPhase, beatPulse, beatCount: 1, bpm: 0,
        low: energyLevel, mid: energyLevel * 0.8, high: energyLevel * 0.65,
        onsetLow: 0, onsetMid: 0, onsetHigh: 0,
        amplitude: clamp(0.35 + 0.4 * energy + 0.2 * speed, 0, 1),
        amplitudeOnset: 0,
        energy,
        section: 'Manual', progress: clamp(0.3 + 0.4 * speed, 0, 1),
        fillRamp: clamp(speed, 0, 1),
      });
      let col = render && Array.isArray(render.color) ? render.color : colors[0];
      let lum = render && Number.isFinite(render.lum) ? render.lum : 0.55;
      // A direct rainbow layer guarantees a visible waterfall/rotation even
      // when the selected look is mostly a spatial mask.
      const flowColor = hslToRgb([localHue, 0.95, 0.56]);
      col = mixRgb(col, flowColor, 0.28);
      const wave = 0.5 + 0.5 * Math.cos(flow * 3.2 - this.manual.phase * Math.PI * 2);
      lum += 0.1 * wave * (0.35 + 0.65 * speed) + 0.06 * energy;
      lum *= brightnessFactor * (0.78 + 0.22 * energy);
      if (brightness <= 0) lum = 0;
      lum = Math.max(0.06, Number.isFinite(lum) ? lum : 0.06);
      const safeCol = [
        Number.isFinite(col?.[0]) ? col[0] : 0,
        Number.isFinite(col?.[1]) ? col[1] : 0,
        Number.isFinite(col?.[2]) ? col[2] : 0,
      ];
      frame.panels.push({
        id: p.id,
        color: [
          Math.round(clamp(safeCol[0] * lum, 0, 255)),
          Math.round(clamp(safeCol[1] * lum, 0, 255)),
          Math.round(clamp(safeCol[2] * lum, 0, 255)),
        ],
      });
    }
    return frame;
  }

  idleFrame(now) {
    const active = !this.settings.blackout;
    const t = now / 1000;
    const panels = [];
    const base = active ? hexToRgb('#00bbf9') : [0, 0, 0];
    for (const p of this.layout.panels) {
      if (!active) { panels.push({ id: p.id, color: [0, 0, 0] }); continue; }
      if (this.whiteout) { panels.push({ id: p.id, color: [255, 255, 255] }); continue; }
      const r = Number.isFinite(p.radius) ? p.radius : 0;
      const a = Number.isFinite(p.angle) ? p.angle : 0;
      const glow = 0.1 + 0.05 * Math.sin(t * 1.8 + r * 5);
      const c = mixRgb(base, '#9b5de5', 0.3 + 0.3 * Math.sin(t * 0.4 + a));
      panels.push({
        id: p.id,
        color: [Math.round(clamp(c[0] * glow, 0, 255)), Math.round(clamp(c[1] * glow, 0, 255)), Math.round(clamp(c[2] * glow, 0, 255))],
      });
    }
    this.currentFrame = { at: now, active: null, panels, idle: true, transition: 0, whiteout: this.whiteout };
    return this.currentFrame;
  }

  publicState() {
    const decks = [];
    for (const d of this.decks.values()) {
      if (d.id === this.simDeckId && this.mode !== 'sim') continue;
      decks.push({
        id: d.id,
        name: d.id === this.simDeckId ? 'SIM' : `CDJ ${d.id}`,
        loaded: !!d.track,
        track: d.track ? { id: d.track.id, title: d.track.title, artist: d.track.artist, bpm: d.track.bpm, durationMs: d.track.durationMs } : null,
        playState: d.status.playState,
        isPlaying: d.status.isPlaying,
        isOnAir: d.status.isOnAir,
        isMaster: d.status.isMaster,
        bpm: d.status.effectiveBpm,
        spin: d.spin.active,
        loop: d.loop.active,
        loopValue: d.loop.active ? (d.loop.value || null) : null,
        loopColor: d.loop.active ? (d.loop.color || null) : null,
        phrase: d.phrase?.type || null,
        energy: d.phrase?.energy ?? null,
        look: d.look || null,
        baseLook: d.baseLook || null,
        paletteTheme: d.paletteTheme || null,
        positionMs: Math.round(this.positionNow(d, Date.now())),
        performanceAt: d.performanceAt,
      });
    }
    const focusDeck = this.focusId !== null ? this.decks.get(this.focusId) : null;
    const fallbackDeck = focusDeck || [...this.decks.values()].find((d) => d.id !== this.simDeckId && d.track)
      || [...this.decks.values()].find((d) => d.track) || null;
    return {
      mode: this.mode, whiteout: this.whiteout, focusId: this.focusId,
      look: focusDeck?.look || this.currentFrame?.active?.look || fallbackDeck?.look || null,
      baseLook: focusDeck?.baseLook || this.currentFrame?.active?.baseLook || fallbackDeck?.baseLook || null,
      theme: this.settings.theme, brightness: this.settings.brightness,
      intensity: this.settings.intensity, punch: this.settings.punch,
      blackout: this.settings.blackout, motion: this.settings.motion,
      decks, settings: this.settings,
    };
  }
}

function deltaOrDirection(delta) {
  return delta < 0 ? 'jumpBack' : 'jumpForward';
}

module.exports = {
  ShowEngine, THEMES, BANK_THEMES, PHRASE_ENERGY, LOOKS, LOOK_NAMES, LOOP_STYLES,
  chooseLook, sectionKeyOf,
};
