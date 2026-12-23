'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SEGMENT_FRAME_SIZE, ZONE_PATTERN_NAMES, ZONE_UPDATE_MS,
  segmentCountForSku, segmentCountForDefinition, zoneModeForDefinition,
  resolveZonePattern, zoneColors, manualZoneColors,
  segmentFramesForColors, ptRealData,
} = require('../src/goveeZones');
const { chooseTubeFx } = require('../src/goveeTubeFx');

const PALETTE = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];

function ctx(extra = {}) {
  return {
    segments: 12,
    palette: PALETTE,
    energy: 0.8,
    amplitude: 0.9,
    amplitudeOnset: 0.3,
    spectrum: { low: 0.7, mid: 0.45, high: 0.25 },
    onset: { low: 0.2, mid: 0.1, high: 0.5 },
    beatPhase: 0.22,
    phraseProgress: 0.4,
    fillProgress: 0.3,
    phrasePulse: 0.2,
    dropPulse: 0.1,
    motion: 1.2,
    t: 12.3,
    index: 0,
    seed: 1.1,
    ...extra,
  };
}

test('H610A is inferred as a 12-zone auto fixture and can be overridden', () => {
  assert.equal(segmentCountForSku('H610A'), 12);
  assert.equal(segmentCountForDefinition({ sku: 'H610A' }), 12);
  assert.equal(segmentCountForDefinition({ sku: 'H610A', segments: 6 }), 6);
  assert.equal(zoneModeForDefinition({ sku: 'H610A' }, 12), 'auto');
  assert.equal(zoneModeForDefinition({ zones: false }, 12), 'off');
  assert.equal(zoneModeForDefinition({ zoneMode: 'fixed' }, 12), 'fixed');
  assert.equal(zoneModeForDefinition({}, 0), 'off');
});

test('every show look renders all 12 zones and follows amplitude, bands and phrases', () => {
  for (const name of ZONE_PATTERN_NAMES) {
    const colors = zoneColors(name, ctx());
    assert.equal(colors.length, 12, name);
    assert.ok(colors.every((c) => c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)), name);
    assert.ok(colors.some((c) => c.some((v) => v > 0)), `${name} should not be black at full input`);
  }

  const low = zoneColors('bars', ctx({ spectrum: { low: 1, mid: 0, high: 0 }, amplitude: 1 }));
  const high = zoneColors('bars', ctx({ spectrum: { low: 0, mid: 0, high: 1 }, amplitude: 1 }));
  assert.notDeepEqual(low, high, 'equaliser bars must follow frequency bands');
  assert.ok(low.slice(0, 4).reduce((n, c) => n + c[0] + c[1] + c[2], 0)
    > low.slice(8).reduce((n, c) => n + c[0] + c[1] + c[2], 0), 'low band should light the low zones');

  const quiet = zoneColors('wave', ctx({ amplitude: 0.05 }));
  const loud = zoneColors('wave', ctx({ amplitude: 1 }));
  assert.notDeepEqual(quiet, loud, 'waveform amplitude must change the wave');

  const intro = zoneColors('orbit', ctx({ section: 'Intro', phraseProgress: 0, fillProgress: 0, phrasePulse: 0, dropPulse: 0 }));
  const chorus = zoneColors('orbit', ctx({ section: 'Chorus', phraseProgress: 0.9, fillProgress: 1, phrasePulse: 1, dropPulse: 0.8 }));
  assert.notDeepEqual(intro, chorus, 'phrase section, progress and accents must shape the zones');
  assert.equal(resolveZonePattern('pulse'), 'ripple');
  assert.equal(resolveZonePattern('chase'), 'orbit');
  assert.equal(resolveZonePattern('spectrum'), 'bars');
  assert.equal(resolveZonePattern('unknown'), 'ripple');
});

test('manual VJ mode moves a palette transport across all segments', () => {
  const a = manualZoneColors({
    segments: 12, palette: PALETTE, phase: 0.1, speed: 0.8, energy: 0.7,
    x: 0.2, y: 0.5, index: 0, seed: 0.5,
  });
  const b = manualZoneColors({
    segments: 12, palette: PALETTE, phase: 0.4, speed: 0.8, energy: 0.7,
    x: 0.2, y: 0.5, index: 0, seed: 0.5,
  });
  assert.equal(a.length, 12);
  assert.ok(new Set(a.map((c) => c.join(','))).size > 2);
  assert.notDeepEqual(a, b);
});

test('segment frames group colours into the LAN ptReal masks', () => {
  const red = [255, 0, 0];
  const blue = [0, 0, 255];
  const colors = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? red : blue));
  const frames = segmentFramesForColors(colors, 12);
  assert.equal(frames.length, 2);
  assert.ok(frames.every((f) => f.length === SEGMENT_FRAME_SIZE));
  assert.deepEqual([...frames[0].subarray(0, 4)], [0x33, 0x05, 0x15, 0x01]);
  assert.deepEqual([...frames[0].subarray(12, 19)], [0x55, 0x05, 0, 0, 0, 0, 0]);
  assert.deepEqual([...frames[1].subarray(12, 19)], [0xaa, 0x0a, 0, 0, 0, 0, 0]);
  for (const frame of frames) {
    let checksum = 0;
    for (let i = 0; i < 19; i += 1) checksum ^= frame[i];
    assert.equal(frame[19], checksum);
  }
  const allRed = segmentFramesForColors(Array.from({ length: 12 }, () => red), 12);
  assert.equal(allRed.length, 1);
  assert.deepEqual([...allRed[0].subarray(12, 19)], [0xff, 0x0f, 0, 0, 0, 0, 0]);
  const packet = ptRealData(allRed);
  assert.equal(packet.command.length, 1);
  assert.deepEqual(Buffer.from(packet.command[0], 'base64'), allRed[0]);
});

test('Govee service queues tube FX zone frames for a 150 ms sender instead of whole-colour writes', () => {
  const { GoveeService } = require('../src/govee');
  const svc = new GoveeService({
    devices: [{ ip: '192.168.100.160', sku: 'H610A', name: 'sticks' }],
    discovery: false,
  });
  svc.started = true;
  svc.tx = {};
  const sent = [];
  const colours = [];
  svc._turn = () => {};
  svc._color = (ip, rgb) => colours.push(rgb);
  svc._brightness = () => {};
  svc._send = (ip, message) => { sent.push({ ip, message }); return true; };

  const frame = {
    active: {
      deckId: 1, trackId: 7, title: 'Test', phrase: 'Chorus', phraseIndex: 2,
      phraseProgress: 0.5, fillProgress: 0.4, look: 'bars', baseLook: 'bars',
      energy: 0.8, amplitude: 0.9, amplitudeOnset: 0.2,
      spectrum: { low: 0.7, mid: 0.4, high: 0.3 },
      onset: { low: 0.2, mid: 0.1, high: 0.4 },
      beat: 4, beatPhase: 0.3, isPlaying: true, drop: false,
      palette: PALETTE,
    },
    panels: [],
  };

  svc.applyFrame(frame, 100_000, { brightness: 0.9, motion: 1.1 });
  const device = svc.devices.get('192.168.100.160');
  assert.equal(device.segments, 12);
  assert.equal(device.zoneMode, 'auto');
  assert.equal(device.tubeFx, 'auto');
  const expectedFx = chooseTubeFx({
    section: frame.active.phrase,
    beatIndex: frame.active.beat,
    phraseIndex: frame.active.phraseIndex,
    t: 100,
    deviceIndex: 0,
  });
  assert.equal(device.zonePattern, expectedFx);
  assert.equal(svc.output.mode, 'zones');
  assert.equal(svc.output.effect, expectedFx);
  assert.equal(device.zonePending.length, 12);
  assert.equal(colours.length, 1, 'wake still uses the documented whole-light command');
  assert.equal(sent.length, 0, 'zone frames are sent on the 150 ms sender');

  device.on = true;
  device.lastWholeAt = 0;
  svc._flushZoneFrames();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.cmd, 'ptReal');
  assert.ok(sent[0].message.data.command.length >= 1);
  assert.ok(sent[0].message.data.command.length <= 12);
  assert.equal(device.zonePending, null);

  svc.applyFrame(frame, 100_100, { brightness: 0.9, motion: 1.1 });
  assert.equal(colours.length, 1, 'already-on zone fixtures do not receive colorwc frames');
  assert.equal(svc.output.mode, 'zones');
  assert.ok(ZONE_UPDATE_MS >= 100);
});

test('fixed zone mode uses the fixture effect and strobe cancels queued zones', () => {
  const { GoveeService } = require('../src/govee');
  const svc = new GoveeService({
    devices: [{ ip: '192.168.100.199', sku: 'H610A', name: 'tower', zoneMode: 'fixed', effect: 'chase' }],
    discovery: false,
  });
  svc.started = true;
  svc._turn = () => {};
  svc._color = () => {};
  svc._brightness = () => {};
  const frame = {
    active: {
      deckId: 1, trackId: 1, phrase: 'Verse', phraseIndex: 1, energy: 0.6,
      amplitude: 0.5, spectrum: { low: 0.3, mid: 0.2, high: 0.1 },
      onset: {}, beat: 1, beatPhase: 0.5, isPlaying: true, look: 'prism',
      palette: PALETTE,
    },
    panels: [],
  };
  svc.applyFrame(frame, 10_000, {});
  const device = svc.devices.get('192.168.100.199');
  assert.equal(device.zonePattern, 'chase');
  assert.ok(device.zonePending);

  const strobe = { ...frame, strobe: true };
  svc.applyFrame(strobe, 10_100, {});
  assert.equal(device.zonePending, null);
  assert.equal(svc.output.mode, 'strobe');
});
