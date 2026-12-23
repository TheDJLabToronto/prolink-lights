'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TUBE_FX_NAMES, TUBE_FX_BY_LOOK, TUBE_FX_BY_EFFECT, TUBE_FX_POOLS,
  normalizeTubeFx, resolveTubeFx, chooseTubeFx, tubeFxColors, sectionKey,
} = require('../src/goveeTubeFx');

const PALETTE = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];

function options(extra = {}) {
  return {
    segments: 12, palette: PALETTE, t: 12.3,
    energy: 0.8, amplitude: 0.9, amplitudeOnset: 0.3,
    spectrum: { low: 0.7, mid: 0.45, high: 0.25 },
    onset: { low: 0.2, mid: 0.1, high: 0.5 },
    beatPhase: 0.22, beatIndex: 5, phraseIndex: 2, phraseProgress: 0.4,
    fillProgress: 0.3, phrasePulse: 0.2, dropPulse: 0.1, motion: 1.2,
    index: 0, seed: 1.1, section: 'Chorus',
    ...extra,
  };
}

function brightness(colors) {
  return colors.reduce((sum, c) => sum + c[0] + c[1] + c[2], 0);
}

test('27 tube FX render valid 12-zone frames and each is visible during a sweep', () => {
  assert.equal(TUBE_FX_NAMES.length, 27);
  for (const name of TUBE_FX_NAMES) {
    let seen = false;
    for (let step = 0; step < 24; step += 1) {
      const t = 10 + step * 0.15;
      const colors = tubeFxColors(name, options({
        t, beatIndex: 1 + step, beatPhase: (step * 0.27) % 1,
        dropPulse: 0, phrasePulse: 0,
      }));
      assert.equal(colors.length, 12, name);
      assert.ok(colors.every((c) => c.length === 3
        && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)), name);
      if (colors.some((c) => c.some((v) => v > 0))) seen = true;
    }
    assert.ok(seen, `${name} should be visible at some point`);
  }
});

test('automatic tube FX walks a phrase section bank by bar and offsets devices', () => {
  assert.equal(sectionKey('Verse 2'), 'Verse');
  assert.equal(sectionKey('Chorus'), 'Chorus');
  assert.equal(sectionKey('Unknown'), 'Track');
  const a = chooseTubeFx({ section: 'Chorus', beatIndex: 1, phraseIndex: 0, deviceIndex: 0, t: 4 });
  const b = chooseTubeFx({ section: 'Chorus', beatIndex: 5, phraseIndex: 0, deviceIndex: 0, t: 4 });
  assert.equal(a, TUBE_FX_POOLS.Chorus[0]);
  assert.equal(b, TUBE_FX_POOLS.Chorus[1]);
  const stick = chooseTubeFx({ section: 'Chorus', beatIndex: 5, phraseIndex: 2, deviceIndex: 0, t: 8 });
  const tower = chooseTubeFx({ section: 'Chorus', beatIndex: 5, phraseIndex: 2, deviceIndex: 1, t: 8 });
  assert.notEqual(stick, tower, 'the two fixtures should play complementary effects');
  assert.ok(TUBE_FX_POOLS.Chorus.includes(stick));
  assert.ok(TUBE_FX_POOLS.Chorus.includes(tower));
});

test('every show look and legacy effect maps to a real tube FX', () => {
  for (const [look, fx] of Object.entries(TUBE_FX_BY_LOOK)) {
    assert.ok(TUBE_FX_NAMES.includes(fx), `${look} -> ${fx}`);
  }
  for (const [effect, fx] of Object.entries(TUBE_FX_BY_EFFECT)) {
    assert.ok(TUBE_FX_NAMES.includes(fx), `${effect} -> ${fx}`);
  }
  assert.equal(resolveTubeFx('storm'), 'lightning');
  assert.equal(resolveTubeFx('police-car'), 'police');
  assert.equal(resolveTubeFx('running'), 'chase');
  assert.equal(normalizeTubeFx('auto'), 'auto');
  assert.equal(normalizeTubeFx('look'), 'look');
  assert.equal(normalizeTubeFx('hue-loop'), 'rainbow');
  assert.equal(normalizeTubeFx('not-a-real-fx'), 'auto');
});

test('hard-edged effects stay in palette or fixed pro colours', () => {
  const paletteKeys = new Set(PALETTE.map((c) => c.join(',')));
  const fixedKeys = new Set([
    [255, 255, 255].join(','), [0, 0, 0].join(','),
    [255, 0, 0].join(','), [0, 0, 255].join(','),
  ]);
  for (const name of ['chaser', 'moving-chaser', 'flag-run', 'marching', 'static']) {
    for (const t of [10, 10.15, 10.3, 10.45]) {
      const colors = tubeFxColors(name, options({ t, beatIndex: 3 + Math.floor(t), dropPulse: 0 }));
      for (const color of colors) {
        const key = color.join(',');
        assert.ok(paletteKeys.has(key) || fixedKeys.has(key), `${name} emitted ${key}`);
      }
    }
  }
  for (const color of tubeFxColors('police', options({ beatPhase: 0.5, energy: 0.2 }))) {
    const key = color.join(',');
    assert.ok(fixedKeys.has(key), `police emitted ${key}`);
  }
});

test('low/mid/high bands, amplitude, phrases and drops drive tube FX', () => {
  const low = tubeFxColors('multi-color', options({
    spectrum: { low: 1, mid: 0, high: 0 }, amplitude: 0, onset: {},
  }));
  const high = tubeFxColors('multi-color', options({
    spectrum: { low: 0, mid: 0, high: 1 }, amplitude: 0, onset: {},
  }));
  assert.notDeepEqual(low, high);
  assert.ok(brightness(low.slice(0, 4)) > brightness(low.slice(8)), 'low band fills the left third');

  const quiet = tubeFxColors('fire', options({ amplitude: 0.02, t: 12.3 }));
  const loud = tubeFxColors('fire', options({ amplitude: 1, t: 12.3 }));
  assert.notDeepEqual(quiet, loud, 'fire flicker should use waveform amplitude');

  const intro = chooseTubeFx({ section: 'Intro', beatIndex: 9, phraseIndex: 1, deviceIndex: 0, t: 5 });
  const chorus = chooseTubeFx({ section: 'Chorus', beatIndex: 9, phraseIndex: 1, deviceIndex: 0, t: 5 });
  assert.notEqual(intro, chorus);
  assert.ok(TUBE_FX_POOLS.Intro.includes(intro));
  assert.ok(TUBE_FX_POOLS.Chorus.includes(chorus));

  const colors = tubeFxColors('firework', options({ dropPulse: 0.95 }));
  assert.ok(colors.every((c) => c.join(',') === '255,255,255'), 'a drop is a hard white hit');
  assert.ok(tubeFxColors('spiral', options()).every((c) => c.length === 3));
});

test('Govee service normalizes and can lock a device to a named tube FX', () => {
  const { GoveeService } = require('../src/govee');
  const svc = new GoveeService({
    devices: [{ ip: '192.168.100.160', sku: 'H610A', name: 'sticks', tubeFx: 'police' }],
    discovery: false,
  });
  const device = svc.devices.get('192.168.100.160');
  assert.equal(device.tubeFx, 'police');
  assert.equal(svc.setTubeFx('192.168.100.160', 'storm').tubeFx, 'lightning');
  assert.equal(svc.list()[0].tubeFx, 'lightning');
  assert.equal(svc.setTubeFx('192.168.100.160', 'not-a-real-fx').tubeFx, 'auto');
  assert.equal(svc.setTubeFx('192.168.100.250', 'police'), null);
});
