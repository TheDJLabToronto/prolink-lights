'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ZONE_NAMES,
  THEMES,
  parseColor,
  paletteForSnapshot,
  beatPhase,
  buildLedFrame,
  LedOutput,
  autoDiscoveryIdle,
  unknownNanoleaf,
} = require('../brick/leds');

function snapshot(overrides = {}) {
  const frame = { ...(overrides.frame || {}) };
  const active = frame.active || {};
  delete frame.active;
  return {
    settings: { theme: 'ember', blackout: false, ...(overrides.settings || {}) },
    whiteout: overrides.whiteout === true,
    frame: {
      at: 1_000_000,
      ...frame,
      active: {
        isPlaying: true,
        bpm: 120,
        beatInBar: 1,
        beatPhase: 0,
        palette: [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]],
        ...active,
      },
    },
  };
}

test('Brick LED zones take the live show palette and pulse on the CDJ beat', () => {
  const start = buildLedFrame(snapshot(), 1_000_000);
  assert.equal(start.mode, 'bpm');
  assert.deepEqual(start.zones, {
    m: 'FF0000', l: '00FF00', r: '0000FF', f1: '00FF00', f2: '0000FF', rear: 'FFFFFF',
  });
  const later = buildLedFrame(snapshot(), 1_000_100);
  assert.equal(later.mode, 'bpm');
  assert.ok(later.intensity < start.intensity);
  assert.ok(later.zones.m !== start.zones.m);
  // The supplied frame timestamp, not receive time, drives the phase.
  const wrapped = snapshot({ frame: { at: 1_000_000, active: { beatPhase: 0.9 } } });
  assert.ok(Math.abs(beatPhase(wrapped, 1_000_100).phase - 0.1) < 0.0001);
});

test('Brick LEDs show the selected theme before a track is active and hold steady when paused', () => {
  const idle = { settings: { theme: 'aurora' }, whiteout: false, frame: { active: null } };
  assert.deepEqual(paletteForSnapshot(idle), THEMES.aurora.map(parseColor));
  const frame = buildLedFrame(idle, 1_000_000);
  assert.equal(frame.mode, 'steady');
  assert.ok(frame.zones.m !== '000000');
  // Changing the show theme must change the painted zones.
  const other = buildLedFrame({ ...idle, settings: { theme: 'ember' } }, 1_000_000);
  assert.notDeepEqual(other.zones, frame.zones);

  const paused = buildLedFrame(snapshot({ frame: { active: { isPlaying: false } } }), 1_000_000);
  assert.equal(paused.mode, 'steady');
  assert.equal(paused.flashing, false);
});

test('Brick LEDs respect blackout and the R2 white wash', () => {
  const white = buildLedFrame(snapshot({ whiteout: true }), 1_000_000);
  assert.equal(white.mode, 'white');
  assert.ok(ZONE_NAMES.every((zone) => white.zones[zone] === 'FFFFFF'));

  const dark = buildLedFrame(snapshot({ whiteout: true, settings: { blackout: true } }), 1_000_000);
  assert.equal(dark.mode, 'black');
  assert.ok(ZONE_NAMES.every((zone) => dark.zones[zone] === '000000'));
});

test('Brick LED output captures and restores Spruce LED state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brick-leds-'));
  try {
    const original = {
      enable: '0', effect_enable: '0',
      effect_rgb_hex_m: '112233', effect_m: '2', effect_duration_m: '2000', effect_cycles_m: '-1',
      effect_rgb_hex_l: '445566', effect_l: '2', effect_duration_l: '2000', effect_cycles_l: '-1',
      effect_rgb_hex_r: '778899', effect_r: '2', effect_duration_r: '2000', effect_cycles_r: '-1',
      effect_rgb_hex_f1: 'AABBCC', effect_f1: '2', effect_duration_f1: '2000', effect_cycles_f1: '-1',
      effect_rgb_hex_f2: 'DDEEFF', effect_f2: '2', effect_duration_f2: '2000', effect_cycles_f2: '-1',
      effect_rgb_hex_rear: '010203', effect_rear: '2', effect_duration_rear: '2000', effect_cycles_rear: '-1',
    };
    for (const [name, value] of Object.entries(original)) {
      fs.writeFileSync(path.join(dir, name), value);
    }
    const output = new LedOutput(dir);
    assert.equal(output.available, true);
    assert.equal(output.open(), true);
    output.apply(buildLedFrame(snapshot(), 1_000_000).zones);
    assert.equal(fs.readFileSync(path.join(dir, 'effect_rgb_hex_m'), 'utf8'), 'FF0000');
    assert.equal(fs.readFileSync(path.join(dir, 'effect_m'), 'utf8'), '4');
    assert.equal(fs.readFileSync(path.join(dir, 'enable'), 'utf8'), '1');
    assert.equal(fs.readFileSync(path.join(dir, 'effect_enable'), 'utf8'), '1');
    assert.equal(fs.readFileSync(path.join(dir, 'effect_duration_m'), 'utf8'), '1000');
    output.restore();
    for (const [name, value] of Object.entries(original)) {
      assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), value, name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto discovery waits for an idle show and ignores already-configured Nanoleafs', () => {
  assert.equal(autoDiscoveryIdle(null), false);
  assert.equal(autoDiscoveryIdle({ frame: { active: { isPlaying: true } }, settings: {} }), false);
  assert.equal(autoDiscoveryIdle({ frame: { active: { isPlaying: true } }, whiteout: true, settings: {} }), false);
  assert.equal(autoDiscoveryIdle({ frame: { active: { isPlaying: false } }, settings: { blackout: true } }), false);
  assert.equal(autoDiscoveryIdle({ frame: { active: { isPlaying: false } }, settings: {} }), true);

  assert.deepEqual(
    unknownNanoleaf([{ ip: '192.168.100.50' }, { ip: '192.168.100.51' }], [{ ip: '192.168.100.50' }])
      .map((x) => x.ip),
    ['192.168.100.51'],
  );
});

test('Brick LEDs mirror the manual show rainbow', () => {
  const { buildLedFrame } = require('../brick/leds');
  const snapshot = {
    settings: { theme: 'auto', brightness: 0.82, intensity: 0.7, blackout: false },
    whiteout: false,
    frame: {
      at: 1000,
      active: null,
      manual: {
        active: true, phase: 0.2, x: 0, y: 1, speed: 0.9, energy: 0.7,
        palette: [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 0, 255]],
      },
      panels: [],
    },
  };
  const frame = buildLedFrame(snapshot, 1200);
  assert.equal(frame.mode, 'manual');
  assert.equal(frame.flashing, false);
  assert.ok(new Set(Object.values(frame.zones)).size > 1, 'zone colours should follow the flow');
});

test('Brick LED zones strobe red/blue from L2 and respect white/blackout priority', () => {
  const strobe = buildLedFrame(snapshot({ whiteout: true, frame: { strobe: true } }), 1_000_000);
  assert.equal(strobe.mode, 'strobe');
  assert.ok(ZONE_NAMES.every((zone) => strobe.zones[zone] === '0000FF' || strobe.zones[zone] === 'FF0000'));
  const later = buildLedFrame(snapshot({ whiteout: true, frame: { strobe: true } }), 1_000_033);
  assert.notDeepEqual(later.zones, strobe.zones);
  const dark = buildLedFrame(snapshot({ whiteout: true, settings: { blackout: true }, frame: { strobe: true } }), 1_000_000);
  assert.equal(dark.mode, 'black');
  assert.ok(ZONE_NAMES.every((zone) => dark.zones[zone] === '000000'));
});
