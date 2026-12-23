'use strict';

// Professional tube-light style effects for Govee H610A zones.
//
// The effect names are deliberately modelled on the standalone program lists
// of two real multizone tube families:
//   * Astera FP1 Titan Tube: static/fade colours, simple/double/flag running,
//     spiral, rainbow, fire, static/moving chasers and moving strobe chasers.
//     Astera's "softness" goes down to a hard colour change, which is the
//     default here instead of slowly crossfading palette colours.
//   * Nanlite PavoTube II 60XR/30XR: Storm, Police Car, TV, Paparazzi,
//     Candle/Fire, Disco, Bad Bulb, Firework, Explosion, Welding, and the
//     pixel effects Scrolling, Marching, Flame, Rainbow and Driving.
// The pro fixtures have 16 (Titan) or up to 20 pixels; the H610A exposes 12
// zones.  Each effect below works in zone units and adds live audio drive
// from the Pro DJ Link show: amplitude, low/mid/high bands, onsets, beat,
// phrase section/progress/fill and drop accents.
//
// No palette interpolation is used for beats: colours come from the current
// four-colour show palette as discrete hits, so the fixtures snap between
// phases instead of morphing for several frames.

const { clamp, mod, hslToRgb } = require('./util');

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const ICE = [150, 220, 255];
const WARM = [
  [255, 80, 0], [255, 145, 20], [255, 205, 80], [255, 250, 190],
];

function paletteNormalize(palette) {
  const list = Array.isArray(palette) && palette.length ? palette : [WHITE];
  return list.map((c) => (Array.isArray(c)
    ? c.map((v) => clamp(Number(v) || 0, 0, 255))
    : WHITE.slice()));
}

function pick(p, i) {
  const n = p.palette.length;
  return p.palette[((Math.floor(Number(i) || 0) % n) + n) % n];
}

function hash32(x) {
  let n = (Number(x) || 0) >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

function rand(...values) {
  let h = 2166136261;
  for (const value of values) {
    h ^= (Number(value) || 0) | 0;
    h = Math.imul(h, 16777619);
  }
  return hash32(h);
}

function beatAt(p) {
  if (Number.isFinite(Number(p.beatIndex)) && Number(p.beatIndex) > 0) return Number(p.beatIndex);
  return Math.floor(p.t * 2) + 1;
}

function barAt(p) {
  return Math.floor((beatAt(p) - 1) / 4);
}

function lit(color, level = 1) {
  return { color, level };
}

function off() {
  return { color: BLACK, level: 0 };
}

function circularDistance(a, b, n) {
  const d = Math.abs(a - b);
  return Math.min(d, n - d);
}

function nextBeatColor(p, group = 0) {
  const beat = beatAt(p);
  const index = Math.floor(rand(beat, group, p.seed) * p.palette.length);
  return pick(p, index);
}

const FX = {
  // Nanlite INT Loop / Astera tone pulse, but stepped and beat-locked instead
  // of a rounded fade.  The whole fixture changes intensity and palette on
  // discrete steps.
  pulse(p) {
    const steps = [1, 0.62, 0.28, 0.08];
    const step = Math.floor((p.t * (1.5 + 1.4 * p.energy + 0.9 * p.fillProgress) * p.motion + p.seed + p.bar * 0.17) * 4) % 4;
    const color = pick(p, Math.floor((beatAt(p) + p.bar) / 2) + p.phraseIndex);
    return lit(color, steps[step]);
  },

  // Astera SIMPLE RUNNING: one hard pixel (or a short block with amplitude)
  // travels over a black background.
  chase(p) {
    const rate = (7 + 9 * p.energy + 4 * p.fillProgress) * p.motion;
    const head = mod(Math.floor(p.t * rate + p.seed * 4 + p.phraseProgress * 2 + p.index * 1.3), p.n);
    const width = 1 + Math.min(2, Math.floor(p.amp * 2.5));
    if (circularDistance(p.i, head, p.n) >= width) return off();
    return lit(p.oHigh > 0.55 ? WHITE : nextBeatColor(p, 0), 1);
  },

  // Astera DOUBLE RUNNING: two heads from opposite ends, each with its own
  // palette colour.
  'double-run'(p) {
    const rate = (7 + 8 * p.energy) * p.motion;
    const headA = mod(Math.floor(p.t * rate + p.seed * 4), p.n);
    const headB = mod(p.n - 1 - Math.floor(p.t * rate + p.seed * 4), p.n);
    const width = 1 + (p.amp > 0.68 ? 1 : 0);
    if (circularDistance(p.i, headA, p.n) < width) return lit(pick(p, 0), 1);
    if (circularDistance(p.i, headB, p.n) < width) return lit(pick(p, 2), 1);
    return off();
  },

  // Astera FLAG RUNNING: a three-colour flag runs over black.
  'flag-run'(p) {
    const rate = (5 + 6 * p.energy) * p.motion;
    const head = mod(Math.floor(p.t * rate + p.seed * 5), p.n + 3);
    const offset = p.i - (head - 3);
    if (offset < 0 || offset > 2) return off();
    const base = Math.floor(beatAt(p) / 2) % p.palette.length;
    const color = p.oHigh > 0.6 && offset === 2 ? WHITE : pick(p, base + offset);
    return lit(color, 1);
  },

  // Astera STATIC CHASER, emphasis 2: four random palette blocks change on
  // every beat and the fourth beat drops the whole fixture to black.
  chaser(p) {
    const beat = beatAt(p);
    if (beat % 4 === 3) return off();
    const group = Math.min(3, Math.floor((p.i / p.n) * 4));
    const color = p.oHigh > 0.62 && group === 0 ? WHITE : nextBeatColor(p, group);
    return lit(color, 1);
  },

  // Astera MOVING CHASER: the four colour blocks keep their beat-locked
  // palette but shift one position at a time.
  'moving-chaser'(p) {
    const step = Math.floor(p.t * (8 + 6 * p.energy) * p.motion + p.seed * 11);
    const group = Math.floor(p.i / 2);
    const beat = beatAt(p);
    const color = pick(p, group + step + Math.floor(rand(beat, 0, p.seed) * p.palette.length));
    const blackout = beat % 4 === 3 && p.energy > 0.45;
    return blackout ? off() : lit(color, 1);
  },

  // Astera MOVING STROBE: only a moving subset of the colour blocks strobes.
  'strobe-chaser'(p) {
    const step = Math.floor(p.t * (9 + 8 * p.energy) * p.motion + p.seed * 6);
    const gate = p.beatPhase < 0.58;
    const even = mod(p.i + step, 2) === 0;
    if (!gate || !even) return off();
    const group = Math.floor(p.i / 2);
    const color = pick(p, group + step + Math.floor(rand(beatAt(p), 0, p.seed) * p.palette.length));
    return lit(p.oHigh > 0.55 && even ? WHITE : color, 1);
  },

  // Astera SPIRAL 2 COLOURS: the colour walks in from both ends, one pixel
  // at a time, then reverses; a new colour pair starts each cycle.
  spiral(p) {
    const raw = p.t * (0.25 + 0.22 * p.energy + 0.2 * p.fillProgress) * p.motion + p.seed * 0.17;
    const cyclePhase = mod(raw, 2);
    const half = cyclePhase <= 1 ? cyclePhase : 2 - cyclePhase;
    const filled = Math.ceil(half * (p.n / 2));
    const pairIndex = Math.floor(raw / 2) * 2;
    const c1 = pick(p, pairIndex);
    const c2 = pick(p, pairIndex + 1);
    const on = p.i < filled || p.i >= p.n - filled;
    return lit(on ? c2 : c1, 1);
  },

  // Astera position wipe / Nanlite Scrolling: a hard edge moves through the
  // tube, replacing one palette colour with the next.  No crossfade.
  wipe(p) {
    const pos = mod(p.t * (0.45 + 0.55 * p.energy + 0.5 * p.fillProgress) * p.motion + p.seed * 0.31, 2);
    const head = Math.floor((pos <= 1 ? pos : 2 - pos) * (p.n + 1));
    const cycle = Math.floor(p.t * (0.45 + 0.55 * p.energy + 0.5 * p.fillProgress) * p.motion + p.seed * 0.31);
    const c1 = pick(p, cycle);
    const c2 = pick(p, cycle + 1);
    if (p.i === head) return lit(WHITE, 1);
    return lit(p.i < head ? c2 : c1, 1);
  },

  // Astera FIRE / Nanlite Candle/Fire: irregular per-zone flicker between
  // palette flashes and black; low/mid energy controls the burn.
  fire(p) {
    const tick = Math.floor(p.t * (9 + 6 * p.energy) * p.motion + p.seed * 4);
    const chance = 0.28 + 0.48 * p.amp + 0.18 * p.low;
    const r = rand(p.i, tick, p.seed);
    if (r >= chance) return off();
    if (r < chance * 0.22) return lit(pick(p, 1), 0.75);
    if (r < chance * 0.58) return lit(pick(p, 0), 1);
    return lit(pick(p, 2), 0.42);
  },

  // Astera/Nanlite RAINBOW: all 12 zones are different discrete hue blocks
  // and the hue sequence steps forward in 30-degree jumps.
  rainbow(p) {
    const hueStep = 30;
    const offset = Math.floor((p.t * (80 + 80 * p.energy) * p.motion + p.seed * 60) / hueStep) * hueStep;
    const hue = mod(offset + Math.floor((p.i / p.n) * 12) * hueStep, 360);
    return lit(hslToRgb([hue / 360, 1, 0.5]), 1);
  },

  // Nanlite STORM / Astera lightning: irregular hard white/ice flashes in
  // moving clusters.  High-band onsets and amplitude raise the strike rate.
  lightning(p) {
    const tick = Math.floor(p.t * (11 + 8 * p.energy) * p.motion + p.seed * 3);
    const strike = rand(tick, 19, p.seed) < (0.18 + 0.36 * p.high + 0.35 * p.ampOnset + 0.2 * p.energy);
    if (!strike) return lit(pick(p, 2), 0.12);
    const r = rand(p.i, tick, p.seed);
    if (r < 0.42) return lit(WHITE, 1);
    if (r < 0.73) return lit(ICE, 1);
    if (r < 0.88) return lit(pick(p, 2), 1);
    return off();
  },

  // Nanlite POLICE CAR: hard red/blue blocks with a fast swap.  The beat can
  // add a white centre hit at high energy.
  police(p) {
    const step = Math.floor(p.t * (4 + 3 * p.energy) * p.motion + p.seed * 2);
    const group = Math.floor((p.i / p.n) * 4);
    const color = ((group % 2) ^ (step % 2)) ? RED : BLUE;
    if (p.beatPhase < 0.08 && p.energy > 0.68) return lit(WHITE, 1);
    return lit(color, 1);
  },

  // Nanlite PAPARAZZI: sparse hard white flashes on individual zones, with
  // more bursts when high-band onsets or amplitude spikes.
  paparazzi(p) {
    const tick = Math.floor(p.t * (12 + 10 * p.energy) * p.motion + p.seed * 5);
    const threshold = 0.14 + 0.42 * p.ampOnset + 0.30 * p.high;
    const r = rand(p.i, tick, p.seed);
    if (r < threshold) return lit(WHITE, 1);
    if (r < threshold + 0.08) return lit(pick(p, 2), 0.18);
    return off();
  },

  // Nanlite FIREWORK: a new palette burst every two beats; a bright shell
  // travels outward from the centre with hard rings.
  firework(p) {
    const beatPos = beatAt(p) + p.beatPhase;
    const period = p.energy > 0.72 ? 1.5 : 2;
    const phase = mod(beatPos / period, 1);
    const burst = Math.floor(beatPos / period);
    const dist = Math.abs(p.i - (p.n - 1) / 2);
    const radius = phase * (p.n / 2 + 0.5);
    const ring = Math.abs(dist - radius) < 0.85;
    const core = phase < 0.16 && dist < 1.3;
    if (core) return lit(WHITE, 1);
    if (ring) return lit(pick(p, burst), 1);
    if (p.ampOnset > 0.25 && rand(p.i, burst, p.seed) < 0.22) return lit(pick(p, burst + 2), 1);
    return off();
  },

  // Nanlite EXPLOSION: a full-fixture white blast followed by hard palette
  // rings and black every two beats.  Drops force the white phase.
  explosion(p) {
    const beatPos = beatAt(p) + p.beatPhase;
    const phase = mod(beatPos / 2, 1);
    if (p.dropPulse > 0.55) return lit(WHITE, 1);
    if (phase < 0.16) return lit(WHITE, 1);
    if (phase < 0.34) return lit(pick(p, Math.floor(beatPos / 2) + 1), 1);
    if (phase < 0.50) return lit(pick(p, Math.floor(beatPos / 2) + 3), 1);
    if (phase < 0.58) return lit(pick(p, 0), 0.55);
    return off();
  },

  // Nanlite WELDING: a localized blue-white flicker wandering along the
  // fixture, with lots of black between arcs.
  welding(p) {
    const tick = Math.floor(p.t * (12 + 8 * p.energy) * p.motion + p.seed * 7);
    const focus = rand(tick, 31, p.seed) * p.n;
    const arc = rand(tick, 47, p.seed) < (0.30 + 0.35 * p.high + 0.3 * p.ampOnset);
    if (!arc || Math.abs(p.i - focus) > 1.2) return off();
    return lit(p.ampOnset > 0.35 || Math.abs(p.i - focus) < 0.6 ? WHITE : ICE, 1);
  },

  // Nanlite TV: blocky, hard-edged static with a moving bright scan line.
  tv(p) {
    const tick = Math.floor(p.t * (8 + 4 * p.energy) * p.motion + p.seed * 5);
    const block = Math.floor(p.i / 2);
    const r = rand(block, tick, p.seed);
    const scan = Math.floor(p.t * (4 + 3 * p.energy) * p.motion + p.seed * 5) % p.n;
    if (p.i === scan && r < 0.9) return lit(WHITE, 1);
    if (r < 0.28) return lit(WHITE, 1);
    if (r < 0.47) return lit(pick(p, 2), 1);
    if (r < 0.60) return lit(ICE, 0.8);
    if (r < 0.72) return lit(pick(p, 0), 0.65);
    return off();
  },

  // Nanlite BAD BULB: the base colour is mostly solid, with per-zone
  // dropouts and irregular white flashes.
  'bad-bulb'(p) {
    const tick = Math.floor(p.t * (7 + 5 * p.energy) * p.motion + p.seed * 3);
    const r = rand(p.i, tick, p.seed);
    if (r < 0.11) return off();
    if (r < 0.17) return lit(WHITE, 1);
    return lit(pick(p, 0), 1);
  },

  // Nanlite DISCO: a handful of hard, independently moving colour spots over
  // black.  Amplitude adds extra spots.
  disco(p) {
    const count = 3 + Math.min(3, Math.floor(p.amp * 3));
    for (let k = 0; k < count; k += 1) {
      const speed = 4 + 3 * k + 3 * p.energy;
      const pos = mod(Math.floor(p.t * speed * p.motion + p.seed * (3 + k) + k * 2.3), p.n);
      if (p.i === pos) return lit(pick(p, k), 1);
    }
    return off();
  },

  // Nanlite Candle/Fire, slower warm variant.  Deliberately keeps its own
  // candle colour family instead of the show palette.
  candle(p) {
    const tick = Math.floor(p.t * (3.5 + 2.5 * p.energy) * p.motion + p.seed * 2);
    const r = rand(p.i, tick, p.seed);
    if (r < 0.16 + 0.12 * p.amp) return off();
    if (r < 0.40) return lit(WARM[1], 0.85);
    if (r < 0.70) return lit(WARM[0], 0.7);
    return lit(WARM[2], 0.5);
  },

  // Nanlite MARCHING: four hard blocks, stepped one block at a time on each
  // beat rather than fading continually.
  marching(p) {
    const beat = beatAt(p);
    const block = Math.min(3, Math.floor((p.i / p.n) * 4));
    const shift = beat + (p.section === 'Chorus' ? 1 : 0);
    return lit(pick(p, block + shift), 1);
  },

  // Nanlite DRIVING: a bright white head with a short palette-coloured tail
  // moves along the tube; direction flips each bar.
  driving(p) {
    const dir = p.bar % 2 === 0 ? 1 : -1;
    const head = mod(Math.floor(p.t * (7 + 7 * p.energy) * p.motion + p.seed * 5) * dir, p.n);
    const offset = mod((p.i - head) * dir, p.n);
    if (offset >= 0 && offset <= 1) return lit(WHITE, 1);
    if (offset > 1 && offset <= 3) return lit(pick(p, Math.floor(offset - 2)), 0.85);
    return off();
  },

  // Show-friendly rain: sparse hard streaks dropping along the fixture.  The
  // high band and high onsets add/accelerate streaks.
  rain(p) {
    const step = Math.floor(p.t * (8 + 6 * p.energy + 3 * p.fillProgress) * p.motion + p.seed * 5);
    const on = mod(p.i + step, 4) === 0 || (p.oHigh > 0.35 && mod(p.i + step, 7) === 2);
    if (!on) return off();
    return lit(pick(p, Math.floor((p.i + step) / 4)), p.amp > 0.68 ? 1 : 0.72);
  },

  // Nanlite MULTI-COLOR as a hard 3-band equaliser.  Low/mid/high each own a
  // third of the tube; the fill within each third is the current band level.
  'multi-color'(p) {
    const third = p.n / 3;
    const bandIndex = Math.min(2, Math.floor(p.i / third));
    const local = (p.i - bandIndex * third) / third;
    const level = [p.low, p.mid, p.high][bandIndex];
    const onset = [p.oLow, p.oMid, p.oHigh][bandIndex];
    const litZones = clamp(level + onset * 0.45 + p.amp * 0.2 + p.fillProgress * 0.12, 0, 1);
    if (local >= litZones) return off();
    return lit(pick(p, bandIndex), 1);
  },

  // Astera static 4 colour split, with a slow palette rotation every four
  // beats.  Included for the classic no-motion look.
  static(p) {
    const block = Math.min(3, Math.floor((p.i / p.n) * 4));
    const shift = Math.floor(beatAt(p) / 4);
    return lit(pick(p, block + shift), 1);
  },

  // Hard palette bands scrolling one step at a time (Nanlite Gradient/Cycle).
  gradient(p) {
    const step = Math.floor(p.t * (4 + 4 * p.energy) * p.motion + p.seed * 3);
    const block = Math.min(3, Math.floor((p.i / p.n) * 4));
    return lit(pick(p, block + step), 1);
  },
};

const TUBE_FX_NAMES = Object.keys(FX);

const TUBE_FX_ALIASES = {
  'hue-loop': 'rainbow',
  'int-loop': 'pulse',
  'intensity-loop': 'pulse',
  storm: 'lightning',
  'police-car': 'police',
  flame: 'fire',
  scrolling: 'chase',
  running: 'chase',
  'double-running': 'double-run',
  'flag-running': 'flag-run',
  'static-chaser': 'chaser',
  'moving-strobe': 'strobe-chaser',
};

const TUBE_FX_BY_LOOK = {
  ripple: 'pulse',
  helix: 'spiral',
  prism: 'rainbow',
  bloom: 'firework',
  groove: 'chaser',
  storm: 'lightning',
  scan: 'wipe',
  rise: 'marching',
  rain: 'rain',
  wave: 'flag-run',
  shutter: 'strobe-chaser',
  spiral: 'double-run',
  orbit: 'disco',
  tunnel: 'moving-chaser',
  bars: 'multi-color',
  starburst: 'explosion',
  diagonal: 'police',
  zigzag: 'driving',
};

const TUBE_FX_BY_EFFECT = {
  pulse: 'pulse',
  chase: 'chase',
  wave: 'flag-run',
  sweep: 'wipe',
  spark: 'paparazzi',
  drift: 'spiral',
  shimmer: 'tv',
  ambient: 'rainbow',
};

const TUBE_FX_POOLS = {
  Intro: ['rainbow', 'spiral', 'fire', 'candle', 'tv', 'moving-chaser', 'wipe', 'marching', 'gradient', 'static'],
  Verse: ['pulse', 'chase', 'double-run', 'flag-run', 'chaser', 'marching', 'driving', 'rainbow', 'disco', 'tv', 'bad-bulb', 'multi-color'],
  Up: ['spiral', 'marching', 'flag-run', 'moving-chaser', 'chaser', 'pulse', 'strobe-chaser', 'lightning', 'paparazzi', 'firework'],
  Chorus: ['police', 'lightning', 'paparazzi', 'firework', 'explosion', 'welding', 'disco', 'strobe-chaser', 'moving-chaser', 'bad-bulb', 'chaser', 'chase'],
  Down: ['fire', 'tv', 'rain', 'moving-chaser', 'spiral', 'wipe', 'rainbow', 'bad-bulb'],
  Bridge: ['candle', 'fire', 'tv', 'bad-bulb', 'rainbow', 'spiral', 'welding', 'rain'],
  Outro: ['wipe', 'spiral', 'fire', 'pulse', 'marching', 'rainbow', 'tv'],
  Track: ['chase', 'rainbow', 'spiral', 'chaser', 'marching', 'flag-run', 'fire', 'tv', 'police', 'firework', 'disco', 'bad-bulb', 'double-run', 'moving-chaser', 'multi-color'],
};

function resolveTubeFx(value) {
  const name = String(value || '').toLowerCase();
  if (FX[name]) return name;
  if (TUBE_FX_ALIASES[name]) return TUBE_FX_ALIASES[name];
  return null;
}

function normalizeTubeFx(value) {
  const raw = String(value || 'auto').toLowerCase();
  if (raw === 'auto' || raw === 'look') return raw;
  return resolveTubeFx(raw) || 'auto';
}


function sectionKey(type) {
  const t = String(type || '');
  if (t === 'Intro' || t === 'Up' || t === 'Chorus' || t === 'Down' || t === 'Outro') return t;
  if (t === 'Bridge') return 'Bridge';
  if (t.startsWith('Verse')) return 'Verse';
  return 'Track';
}

function barFor({ beatIndex, t }) {
  if (Number.isFinite(Number(beatIndex)) && Number(beatIndex) > 0) {
    return Math.floor((Number(beatIndex) - 1) / 4);
  }
  return Math.floor((Number(t) || 0) * 0.8);
}

// Auto mode walks a section-specific bank by bar.  Device index offsets the
// two fixtures so they play complementary effects instead of identical
// copies.  The bank is deliberately broad: a track exposes all of the
// practical and pixel effects rather than one slow colour sweep.
function chooseTubeFx(options = {}) {
  const section = sectionKey(options.section);
  const pool = TUBE_FX_POOLS[section];
  const phrase = Math.max(0, Number(options.phraseIndex) || 0);
  const deviceIndex = Number.isFinite(Number(options.deviceIndex)) ? Number(options.deviceIndex) : 0;
  const idx = mod(barFor(options) + phrase * 2 + deviceIndex, pool.length);
  return pool[idx];
}

function tubeFxColors(fx, options = {}) {
  const palette = paletteNormalize(options.palette);
  const n = Math.max(1, Math.min(56, Math.floor(Number(options.segments) || 12)));
  const t = Number(options.t) || 0;
  const energy = clamp(Number(options.energy) || 0, 0, 1);
  const amp = clamp(Number(options.amplitude ?? energy) || 0, 0, 1);
  const spectrum = options.spectrum || {};
  const onset = options.onset || {};
  const beatPhase = clamp(Number(options.beatPhase) || 0, 0, 1);
  const beatIndex = Number(options.beatIndex) || 0;
  const phraseProgress = clamp(Number(options.phraseProgress) || 0, 0, 1);
  const fillProgress = clamp(Number(options.fillProgress) || 0, 0, 1);
  const phrasePulse = clamp(Number(options.phrasePulse) || 0, 0, 1);
  const dropPulse = clamp(Number(options.dropPulse) || 0, 0, 1);
  const motion = clamp(Number(options.motion) || 1, 0.2, 3);
  const index = Number.isFinite(Number(options.index)) ? Number(options.index) : 0;
  const seed = Number(options.seed) || 0;
  const phraseIndex = Number.isFinite(Number(options.phraseIndex)) ? Number(options.phraseIndex) : 0;
  const section = sectionKey(options.section);
  const name = resolveTubeFx(fx) || 'rainbow';
  const render = FX[name] || FX.rainbow;
  const p = {
    n, palette, t, energy, amp,
    ampOnset: clamp(Number(options.amplitudeOnset) || 0, 0, 1),
    low: clamp(Number(spectrum.low) || 0, 0, 1),
    mid: clamp(Number(spectrum.mid) || 0, 0, 1),
    high: clamp(Number(spectrum.high) || 0, 0, 1),
    oLow: clamp(Number(onset.low) || 0, 0, 1),
    oMid: clamp(Number(onset.mid) || 0, 0, 1),
    oHigh: clamp(Number(onset.high) || 0, 0, 1),
    beatPhase, beatIndex, phraseProgress, fillProgress, phrasePulse, dropPulse,
    motion, index, seed, phraseIndex, section,
    bar: barFor({ beatIndex, t }),
  };
  const phraseHead = phrasePulse > 0.2 ? mod((1 - phrasePulse) * n + 0.5, n) : null;
  const colors = [];
  for (let i = 0; i < n; i += 1) {
    const zone = { ...p, i, z: (i + 0.5) / n };
    const out = render(zone) || off();
    let color = Array.isArray(out.color) ? out.color.slice() : BLACK.slice();
    let level = clamp(Number(out.level) || 0, 0, 1);
    // Phrase changes run a hard white head through the fixture for a few
    // frames; drops are a separate all-white accent.
    if (phraseHead !== null && circularDistance(i, phraseHead, n) < 0.9) {
      color = WHITE.slice();
      level = 1;
    }
    if (dropPulse > 0.78) {
      color = WHITE.slice();
      level = 1;
    }
    colors.push(color.map((v) => Math.round(clamp(Number(v) * level, 0, 255))));
  }
  return colors;
}

module.exports = {
  TUBE_FX_NAMES,
  TUBE_FX_ALIASES,
  TUBE_FX_BY_LOOK,
  TUBE_FX_BY_EFFECT,
  TUBE_FX_POOLS,
  normalizeTubeFx,
  resolveTubeFx,
  chooseTubeFx,
  tubeFxColors,
  sectionKey,
};
