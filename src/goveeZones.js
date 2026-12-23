'use strict';

// Govee LAN multizone support.
//
// Govee's documented LAN API only addresses a light as one whole colour.  The
// H610A Glide Lively wall lights are actually 12 addressable segments and
// accept the same undocumented `ptReal` segment command family that the
// H6088 / H61E0 / H612D use.  The frame layout and segment palette were
// verified over LAN by the open-source govee-local-api project
// (https://github.com/Galorhallen/govee-local-api); govee-lan-bridge
// (https://github.com/JinjAdmin/govee-lan-bridge) documents the same family
// and its pacing.  We implement the small LAN codec here rather than adding a
// cloud/MQTT dependency: the light show stays local and low latency.
//
// A zone pattern receives the analyser output the rest of the show uses:
// waveform amplitude, low/mid/high bands and their onsets, beat phase,
// phrase/section progress, fill progress and drop accents.  Patterns are
// named after the show's look families so `zoneMode: "auto"` follows the
// playing deck; `zoneMode: "fixed"` uses the fixture's own effect name.

const { clamp, mod, mixRgb, shiftHue } = require('./util');

// Segment frame format, as used by the verified govee-local-api H610A entry:
// 33 05 15 01 RR GG BB 00 00 00 00 00 [7-byte little-endian segment mask] XOR
const SEGMENT_FRAME_SIZE = 20;

// H610A has twelve addressable segments.  Other lights can opt in with a
// per-device `segments` count once their command family is known.
const SEGMENT_COUNTS = {
  H610A: 12,
};

// The documented whole-light behaviour is still available with
// `zoneMode: "off"`; `auto` is the default for a segment-capable fixture.
const ZONE_MODES = ['auto', 'fixed', 'off'];

const ZONE_ALIASES = {
  pulse: 'ripple',
  chase: 'orbit',
  wave: 'wave',
  sweep: 'scan',
  spark: 'storm',
  drift: 'prism',
  shimmer: 'rain',
  ambient: 'bloom',
  spectrum: 'bars',
  auto: 'ripple',
};

const ZONE_UPDATE_MS = 150;
const WHITE = [255, 255, 255];

function segmentCountForSku(sku) {
  return SEGMENT_COUNTS[String(sku || '').toUpperCase()] || 0;
}

function segmentCountForDefinition(def = {}) {
  if (def.segments !== undefined && def.segments !== null) {
    const n = Number(def.segments);
    return Number.isFinite(n) ? Math.max(0, Math.min(56, Math.floor(n))) : 0;
  }
  return segmentCountForSku(def.sku || def.model);
}

function zoneModeForDefinition(def = {}, segments) {
  const requested = String(def.zoneMode || '').toLowerCase();
  if (ZONE_MODES.includes(requested)) return requested;
  if (def.zones === false) return 'off';
  return segments > 0 ? 'auto' : 'off';
}

function normalizePalette(palette) {
  const list = Array.isArray(palette) && palette.length ? palette : [WHITE];
  return list.map((c) => (Array.isArray(c)
    ? c.map((v) => clamp(Number(v) || 0, 0, 255))
    : WHITE.slice()));
}

function paletteAt(palette, phase) {
  if (!palette.length) return WHITE.slice();
  const p = mod(Number(phase) || 0, 1);
  const last = palette.length - 1;
  const pos = p * last;
  const i = Math.min(last, Math.floor(pos));
  const j = Math.min(last, i + 1);
  return mixRgb(palette[i], palette[j], pos - i);
}

function pcol(p, i) {
  return p.palette[((i % p.palette.length) + p.palette.length) % p.palette.length];
}

function wave(x) {
  return 0.5 + 0.5 * Math.sin(x * Math.PI * 2);
}

function sectionGain(section, progress, fill) {
  switch (String(section || 'Track')) {
    case 'Intro': return 0.78 + 0.10 * progress;
    case 'Up': return 0.86 + 0.16 * progress + 0.14 * fill;
    case 'Chorus': return 1.04 + 0.08 * progress;
    case 'Down': return 0.88 - 0.05 * progress;
    case 'Bridge': return 0.84 + 0.06 * Math.sin(progress * Math.PI);
    case 'Verse': return 0.88 + 0.07 * progress;
    case 'Outro': return 0.90 - 0.30 * progress;
    default: return 0.90 + 0.06 * progress;
  }
}

// Legacy 18 show-look zone families.  The live Govee service now renders the
// professional tube FX bank in goveeTubeFx.js; these smooth families remain
// for the segment-codec tests and as a reference implementation.  On a 12-zone
// linear fixture they are expressed
// as travelling bands, rings, equaliser bars and beat-locked pulses instead
// of the Nanoleaf wall's 2D geometry.
const PATTERNS = {
  ripple(p) {
    const centre = 1 - Math.abs(p.z - 0.5) * 2;
    const ring = wave(centre * 1.9 - p.t * 0.65 * p.speed - p.phraseProgress * 0.7 + p.devicePhase);
    const color = mixRgb(paletteAt(p.palette, 0.05 + 0.22 * ring), pcol(p, 1), 0.22 * p.low);
    const level = 0.27 + 0.14 * centre + 0.42 * ring * (0.45 + 0.55 * p.low)
      + 0.16 * p.amp + 0.12 * p.beatPulse;
    return { color, level };
  },
  helix(p) {
    const a = wave(p.z * 1.35 + p.t * 0.24 * p.speed + p.devicePhase);
    const b = wave(p.z * 1.35 - p.t * 0.18 * p.speed + 0.25 - p.devicePhase * 0.6);
    const color = mixRgb(paletteAt(p.palette, 0.15 + 0.52 * a), pcol(p, 2), 0.27 * p.low * (1 - b));
    const level = 0.29 + 0.28 * Math.abs(a - b) + 0.18 * p.amp + 0.10 * p.beatPulse + 0.10 * p.energy;
    return { color, level };
  },
  prism(p) {
    const color = shiftHue(
      paletteAt(p.palette, p.z * 0.78 + p.t * 0.034 + p.phraseProgress * 0.16),
      p.z * 125 + 22 * p.beatPulse,
    );
    const level = 0.37 + 0.23 * p.energy + 0.18 * p.high
      + 0.18 * wave(p.z * 1.8 + p.t * 0.16 * p.speed + p.devicePhase);
    return { color, level };
  },
  bloom(p) {
    const centre = 1 - Math.abs(p.z - 0.5) * 2;
    const open = clamp(0.30 + 0.45 * p.phraseProgress + 0.25 * p.fillProgress + 0.16 * p.energy, 0, 1);
    const petal = Math.pow(centre, 1.55) * (0.55 + 0.45 * wave(centre * 2.2 + p.t * 0.11 * p.speed + p.devicePhase));
    const color = mixRgb(paletteAt(p.palette, 0.14 + 0.32 * petal), pcol(p, 1), 0.20 * (1 - centre));
    const level = 0.18 + 0.62 * petal * open + 0.16 * p.amp;
    return { color, level };
  },
  groove(p) {
    const step = Math.floor(p.i + p.t * 0.28 * p.speed + p.beatPhase * 0.5 + p.phraseProgress * 2.4);
    const on = step % 2 === 0;
    const color = on ? paletteAt(p.palette, 0.05 + 0.10 * p.phraseProgress) : paletteAt(p.palette, 0.58);
    const level = (on ? 0.46 : 0.20) + 0.30 * p.beatPulse + 0.22 * p.amp + 0.10 * p.energy;
    return { color, level };
  },
  storm(p) {
    const bolt = Math.pow(
      wave(p.z * 4.1 + p.t * 0.85 * p.speed + p.devicePhase) * wave(p.z * 1.9 - p.t * 0.55 * p.speed + 0.3),
      2.3,
    );
    const flash = clamp(0.65 * p.high + 1.1 * p.oHigh + 0.6 * p.ampOnset, 0, 1);
    const color = mixRgb(paletteAt(p.palette, 0.10 + 0.45 * wave(p.z * 2.3 + p.t * 0.35 + p.devicePhase)), WHITE, 0.28 * bolt * flash);
    const level = 0.17 + 0.35 * p.energy + 0.55 * bolt * flash + 0.10 * p.high;
    return { color, level };
  },
  scan(p) {
    const head = mod(p.t * 0.105 * p.speed + p.phraseProgress * 0.65 + 0.08 + p.index * 0.13, 1);
    const distance = Math.min(Math.abs(p.z - head), 1 - Math.abs(p.z - head));
    const trail = Math.exp(-distance * 8.5);
    const color = mixRgb(paletteAt(p.palette, head + 0.22 * (1 - distance)), WHITE, 0.10 * trail + 0.16 * p.amp);
    const level = 0.19 + 0.38 * trail + 0.20 * p.amp + 0.14 * p.beatPulse + 0.10 * p.energy;
    return { color, level };
  },
  rise(p) {
    const band = Math.pow(wave(p.z + p.t * 0.16 * p.speed + p.phraseProgress * 0.25 + p.devicePhase), 2);
    const fill = clamp(0.35 + 0.65 * p.fillProgress + 0.35 * p.phraseProgress, 0, 1);
    const color = mixRgb(paletteAt(p.palette, 0.13 + 0.45 * p.phraseProgress + 0.22 * band), pcol(p, 2), 0.24 * p.low);
    const level = 0.17 + 0.16 * p.amp + 0.56 * band * (0.35 + 0.65 * fill) + 0.16 * p.beatPulse;
    return { color, level };
  },
  rain(p) {
    const drop = Math.pow(wave(p.t * 0.78 * p.speed + p.z * 2.1 + p.devicePhase), 7);
    const color = mixRgb(paletteAt(p.palette, 0.20 + 0.42 * drop), WHITE, 0.24 * drop + 0.18 * p.high);
    const level = 0.15 + 0.55 * drop * (0.4 + 0.6 * p.high) + 0.20 * p.high + 0.12 * p.oHigh + 0.09 * p.amp;
    return { color, level };
  },
  wave(p) {
    const band = p.z < 1 / 3 ? p.low : (p.z < 2 / 3 ? p.mid : p.high);
    const onset = p.z < 1 / 3 ? p.oLow : (p.z < 2 / 3 ? p.oMid : p.oHigh);
    const bandIndex = p.z < 1 / 3 ? 0 : (p.z < 2 / 3 ? 1 : 2);
    const crest = Math.sin((p.z * 2.4 + p.t * 0.50 * p.speed + p.phraseProgress * 0.5 + p.devicePhase) * Math.PI * 2);
    const color = mixRgb(paletteAt(p.palette, 0.06 + 0.56 * p.z + 0.12 * crest), pcol(p, bandIndex + 1), 0.20 * band);
    const level = 0.21 + 0.38 * band * (0.45 + 0.55 * p.amp)
      + 0.22 * (0.5 + 0.5 * crest) * p.amp + 0.13 * onset + 0.10 * p.beatPulse;
    return { color, level };
  },
  shutter(p) {
    const open = clamp(0.27 + 0.50 * p.beatPulse + 0.22 * p.amp, 0.05, 1);
    const slat = Math.pow(wave(p.i * 0.5 + p.t * 0.11 * p.speed + p.devicePhase * 2), 4);
    const color = mixRgb(paletteAt(p.palette, 0.10 + 0.25 * open), WHITE, 0.22 * slat);
    const level = 0.19 + 0.54 * slat * open + 0.17 * p.energy + 0.10 * p.amp;
    return { color, level };
  },
  spiral(p) {
    const arm = wave(p.z * 2.35 + p.t * 0.24 * p.speed + p.devicePhase);
    const counter = wave(p.z * 2.35 - p.t * 0.15 * p.speed + 0.35);
    const color = mixRgb(paletteAt(p.palette, 0.10 + 0.53 * arm), pcol(p, 2), 0.27 * counter);
    const level = 0.28 + 0.31 * arm + 0.17 * counter + 0.17 * p.amp + 0.10 * p.beatPulse;
    return { color, level };
  },
  orbit(p) {
    const head1 = mod(p.t * 0.19 * p.speed + p.phraseProgress * 0.3 + p.index * 0.17 + p.devicePhase * 0.1, 1);
    const head2 = 1 - mod(p.t * 0.155 * p.speed + 0.25 + p.phraseProgress * 0.2, 1);
    const dist = (h) => Math.min(Math.abs(p.z - h), 1 - Math.abs(p.z - h));
    const trail = Math.max(Math.exp(-dist(head1) * 8), 0.72 * Math.exp(-dist(head2) * 7));
    const color = mixRgb(paletteAt(p.palette, head1 * 0.6 + 0.2), paletteAt(p.palette, head2 * 0.6 + 0.1), 0.35 * trail);
    const level = 0.15 + 0.18 * p.amp + 0.60 * trail + 0.13 * p.beatPulse;
    return { color, level };
  },
  tunnel(p) {
    const centre = Math.abs(p.z - 0.5) * 2;
    const ring = Math.pow(wave(centre * 2.4 - p.t * 0.72 * p.speed + p.devicePhase), 2);
    const color = mixRgb(paletteAt(p.palette, 0.10 + 0.35 * ring), pcol(p, 1), 0.20 * (1 - centre));
    const level = 0.17 + 0.53 * ring * (0.5 + 0.5 * p.amp) + 0.17 * p.low + 0.12 * p.beatPulse;
    return { color, level };
  },
  bars(p) {
    const bandIndex = Math.min(2, Math.floor(p.z * 3));
    const band = [p.low, p.mid, p.high][bandIndex];
    const onset = [p.oLow, p.oMid, p.oHigh][bandIndex];
    const color = mixRgb(pcol(p, bandIndex), pcol(p, bandIndex + 1), 0.18 * p.amp);
    const level = 0.17 + 0.59 * band * (0.45 + 0.55 * p.amp)
      + 0.20 * onset + 0.12 * p.beatPulse;
    return { color, level };
  },
  starburst(p) {
    const centre = 1 - Math.abs(p.z - 0.5) * 2;
    const burst = Math.pow(centre, 2.1) * (0.55 + 0.45 * wave(p.t * 1.1 * p.speed + p.devicePhase));
    const ray = Math.pow(wave(p.i * 0.75 + p.t * 0.18 * p.speed + p.devicePhase), 2);
    const color = mixRgb(paletteAt(p.palette, 0.14 + 0.45 * centre), WHITE, 0.25 * burst * ray);
    const level = 0.17 + 0.50 * burst * ray * (0.45 + 0.55 * p.amp) + 0.18 * p.oLow + 0.10 * p.beatPulse;
    return { color, level };
  },
  diagonal(p) {
    const d = wave(p.z * 1.55 + p.t * 0.20 * p.speed + p.devicePhase * 0.5);
    const color = mixRgb(paletteAt(p.palette, 0.18 + 0.48 * d), pcol(p, 3), 0.20 * (1 - d));
    const level = 0.24 + 0.34 * d + 0.22 * p.amp + 0.12 * p.energy;
    return { color, level };
  },
  zigzag(p) {
    const zig = 1 - Math.abs(2 * mod(p.z * 2 + p.t * 0.11 * p.speed, 1) - 1);
    const ribbon = wave(p.z * 2.8 + zig * 1.2 + p.t * 0.17 * p.speed + p.devicePhase);
    const color = mixRgb(paletteAt(p.palette, 0.08 + 0.36 * zig), pcol(p, 1), 0.28 * ribbon);
    const level = 0.24 + 0.35 * zig + 0.20 * ribbon + 0.15 * p.amp + 0.10 * p.beatPulse;
    return { color, level };
  },
};

const ZONE_PATTERN_NAMES = Object.keys(PATTERNS);

function resolveZonePattern(effect) {
  const name = String(effect || '').toLowerCase();
  if (PATTERNS[name]) return name;
  if (ZONE_ALIASES[name] && PATTERNS[ZONE_ALIASES[name]]) return ZONE_ALIASES[name];
  return 'ripple';
}

function zoneColors(effect, options = {}) {
  const palette = normalizePalette(options.palette);
  const segments = Math.max(1, Math.min(56, Math.floor(Number(options.segments) || 12)));
  const t = Number(options.t) || 0;
  const energy = clamp(Number(options.energy) || 0, 0, 1);
  const amp = clamp(Number(options.amplitude ?? energy) || 0, 0, 1);
  const spectrum = options.spectrum || {};
  const onset = options.onset || {};
  const low = clamp(Number(spectrum.low) || 0, 0, 1);
  const mid = clamp(Number(spectrum.mid) || 0, 0, 1);
  const high = clamp(Number(spectrum.high) || 0, 0, 1);
  const oLow = clamp(Number(onset.low) || 0, 0, 1);
  const oMid = clamp(Number(onset.mid) || 0, 0, 1);
  const oHigh = clamp(Number(onset.high) || 0, 0, 1);
  const ampOnset = clamp(Number(options.amplitudeOnset) || 0, 0, 1);
  const beatPhase = clamp(Number(options.beatPhase) || 0, 0, 1);
  const beatPulse = Math.pow(1 - beatPhase, 2.3);
  const phraseProgress = clamp(Number(options.phraseProgress) || 0, 0, 1);
  const fillProgress = clamp(Number(options.fillProgress) || 0, 0, 1);
  const phrasePulse = clamp(Number(options.phrasePulse) || 0, 0, 1);
  const dropPulse = clamp(Number(options.dropPulse ?? (options.drop ? 1 : 0)) || 0, 0, 1);
  const motion = clamp(Number(options.motion) || 1, 0.2, 3);
  const speed = motion * (0.55 + 0.90 * energy);
  const section = String(options.section || 'Track');
  const gain = sectionGain(section, phraseProgress, fillProgress);
  const index = Number.isFinite(Number(options.index)) ? Number(options.index) : 0;
  const seed = Number(options.seed) || 0;
  const devicePhase = seed + index * 0.23;
  const name = resolveZonePattern(effect);
  const pattern = PATTERNS[name] || PATTERNS.ripple;
  const colors = [];

  for (let i = 0; i < segments; i += 1) {
    const z = (i + 0.5) / segments;
    const p = {
      i, z, segments, palette, t, energy, amp,
      low, mid, high, oLow, oMid, oHigh, ampOnset,
      beatPhase, beatPulse, phraseProgress, fillProgress,
      phrasePulse, dropPulse, motion, speed, section, index, seed, devicePhase,
    };
    const out = pattern(p) || { color: WHITE, level: 0.5 };
    let color = Array.isArray(out.color) ? out.color.slice() : WHITE.slice();
    let level = Number(out.level) || 0.5;
    const accent = wave(z * 1.5 - t * 0.42 * speed + devicePhase + phraseProgress * 0.35);
    color = mixRgb(color, pcol(p, 3), clamp(0.12 * dropPulse + 0.08 * phrasePulse * accent + 0.04 * ampOnset));
    level += 0.18 * dropPulse + 0.10 * phrasePulse * accent + 0.07 * ampOnset * (0.4 + 0.6 * accent);
    level *= gain;
    level = clamp(level, 0.04, 1.05);
    colors.push(color.map((v) => Math.round(clamp(Number(v) * level, 0, 255))));
  }
  return colors;
}

// Manual VJ mode has no deck look or phrase data.  The left stick moves a
// rainbow / palette transport across the zones; magnitude controls its energy.
function manualZoneColors(options = {}) {
  const palette = normalizePalette(options.palette);
  const segments = Math.max(1, Math.min(56, Math.floor(Number(options.segments) || 12)));
  const phase = Number(options.phase) || 0;
  const speed = clamp(Number(options.speed) || 0, 0, 1);
  const energy = clamp(Number(options.energy) || 0, 0, 1);
  const x = clamp(Number(options.x) || 0, -1, 1);
  const y = clamp(Number(options.y) || 0, -1, 1);
  const index = Number.isFinite(Number(options.index)) ? Number(options.index) : 0;
  const seed = Number(options.seed) || 0;
  const colors = [];
  for (let i = 0; i < segments; i += 1) {
    const z = (i + 0.5) / segments;
    const pos = mod(phase + z * 0.9 + x * 0.25 - y * 0.15 + index * 0.11 + seed / (Math.PI * 2), 1);
    // Hard palette pick: the manual transport jumps between palette bands
    // instead of crossfading between every adjacent colour.
    const base = pcol({ palette }, Math.floor(pos * palette.length));
    const ripple = wave(pos * 1.7 + z * 1.3 + index * 0.33 + phase * 0.2);
    const level = clamp(0.43 + 0.34 * speed + 0.18 * energy + 0.17 * ripple, 0.16, 1);
    colors.push(base.map((v) => Math.round(clamp(v * level, 0, 255))));
  }
  return colors;
}

// Encode one segment-colour frame.  The seven-byte mask is the exact layout
// used by the verified H610A implementation; segments above the light's count
// simply stay zero.
function segmentFrame(rgb, mask) {
  const bytes = Buffer.alloc(SEGMENT_FRAME_SIZE);
  bytes[0] = 0x33;
  bytes[1] = 0x05;
  bytes[2] = 0x15;
  bytes[3] = 0x01;
  bytes[4] = clamp(Math.round(Number(rgb?.[0]) || 0), 0, 255);
  bytes[5] = clamp(Math.round(Number(rgb?.[1]) || 0), 0, 255);
  bytes[6] = clamp(Math.round(Number(rgb?.[2]) || 0), 0, 255);
  for (let i = 0; i < 7; i += 1) bytes[12 + i] = i < mask.length ? mask[i] : 0;
  let checksum = 0;
  for (let i = 0; i < 19; i += 1) checksum ^= bytes[i];
  bytes[19] = checksum;
  return bytes;
}

function maskFor(indices) {
  const mask = new Array(7).fill(0);
  for (const i of indices) {
    const n = Number(i);
    if (!Number.isInteger(n) || n < 0 || n >= 56) continue;
    mask[Math.floor(n / 8)] |= 1 << (n % 8);
  }
  return mask;
}

// Group equal colours into one frame each so a 12-zone pattern normally needs
// no more than 12 ptReal frames in one UDP datagram.
function segmentFramesForColors(colors, segments) {
  const n = Math.max(1, Math.min(56, Math.floor(Number(segments) || 12)));
  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    const c = Array.isArray(colors?.[i]) ? colors[i] : [0, 0, 0];
    const rgb = [c[0], c[1], c[2]].map((v) => clamp(Math.round(Number(v) || 0), 0, 255));
    const key = rgb.join(',');
    if (!groups.has(key)) groups.set(key, { rgb, indices: [] });
    groups.get(key).indices.push(i);
  }
  return [...groups.values()].map(({ rgb, indices }) => segmentFrame(rgb, maskFor(indices)));
}

function ptRealData(frames) {
  return {
    command: (frames || []).map((frame) => Buffer.from(frame).toString('base64')),
  };
}

module.exports = {
  SEGMENT_COUNTS,
  SEGMENT_FRAME_SIZE,
  ZONE_ALIASES,
  ZONE_MODES,
  ZONE_PATTERN_NAMES,
  ZONE_UPDATE_MS,
  segmentCountForSku,
  segmentCountForDefinition,
  zoneModeForDefinition,
  resolveZonePattern,
  zoneColors,
  manualZoneColors,
  segmentFrame,
  segmentFramesForColors,
  ptRealData,
};
