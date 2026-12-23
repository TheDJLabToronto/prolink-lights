'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { effectShape, isPrivateIPv4, effectForDevice, paletteAt } = require('../src/govee');

test('Govee effect shapes are continuous colour animations and respond to palette', () => {
  const palette = [[0, 255, 255], [255, 0, 255], [255, 255, 0], [0, 0, 255]];
  const context = {
    palette, energy: 0.8, beatPhase: 0.2, beatIndex: 4, t: 10,
    phraseProgress: 0.3, section: 'Chorus', spectrum: { low: 0.8, mid: 0.5, high: 0.4 },
    drop: false, index: 0, seed: 1.2,
  };
  const a = effectShape('pulse', context);
  const b = effectShape('pulse', { ...context, t: 10.4 });
  assert.ok(a.color.length === 3);
  assert.ok(a.color.some((v) => v > 0));
  assert.ok(a.color.some((v, i) => v !== b.color[i]) || a.level !== b.level);
  const dark = effectShape('pulse', { ...context, palette: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] });
  assert.deepEqual(dark.color, [0, 0, 0]);
});

test('Govee helpers validate private LAN addresses and choose named effects', () => {
  assert.equal(isPrivateIPv4('10.0.0.238'), true);
  assert.equal(isPrivateIPv4('192.168.100.188'), true);
  assert.equal(isPrivateIPv4('8.8.8.8'), false);
  assert.equal(effectForDevice('sticks', 0), 'chase');
  assert.equal(effectForDevice('tower', 0), 'pulse');
  assert.deepEqual(paletteAt([[255, 0, 0], [0, 255, 0]], 0), [255, 0, 0]);
});

test('manual show drives Govee fixtures with staggered rainbow colours', () => {
  const { GoveeService } = require('../src/govee');
  const svc = new GoveeService({
    devices: [
      { ip: '192.168.100.160', name: 'sticks' },
      { ip: '192.168.100.199', name: 'tower' },
    ],
    discovery: false,
  });
  svc.started = true;
  const colors = [];
  svc._turn = () => {};
  svc._color = (ip, rgb) => colors.push({ ip, rgb });
  svc._brightness = () => {};
  const frame = {
    whiteout: false,
    active: null,
    manual: {
      active: true,
      phase: 0.31, speed: 1, energy: 0.75, x: 0, y: 0.8,
      palette: [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 0, 255]],
    },
  };
  svc.applyFrame(frame, 10_000, { brightness: 0.9, intensity: 0.7 });
  assert.equal(svc.output.live, true);
  assert.equal(svc.output.mode, 'manual');
  assert.equal(colors.length, 2);
  assert.notDeepEqual(colors[0].rgb, colors[1].rgb, 'fixture chain should be staggered');
  assert.ok(colors.every((c) => c.rgb.some((v) => v > 0)));
});

test('L2 strobe switches Govee red/blue and takes priority over whiteout', () => {
  const { GoveeService } = require('../src/govee');
  const svc = new GoveeService({
    devices: [{ ip: '192.168.100.160', name: 'sticks' }],
    discovery: false,
  });
  svc.started = true;
  svc._turn = () => {};
  svc._brightness = () => {};
  const colors = [];
  svc._color = (ip, rgb) => colors.push(rgb);
  const frame = { strobe: true, whiteout: true, active: null, panels: [] };
  svc.applyFrame(frame, 10_000, {});
  svc.applyFrame(frame, 10_100, {});
  assert.equal(svc.output.mode, 'strobe');
  assert.equal(colors.length, 2);
  assert.deepEqual(colors[0], [0, 0, 255]);
  assert.deepEqual(colors[1], [255, 0, 0]);
  const before = colors.length;
  svc.applyFrame(frame, 10_200, { blackout: true });
  assert.equal(colors.length, before, 'blackout still suppresses the strobe');
});
