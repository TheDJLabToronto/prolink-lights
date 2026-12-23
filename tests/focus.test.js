'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ShowEngine } = require('../src/showEngine');
const { makeDemoLayout } = require('../src/layout');

function track(id, title) {
  const grid = Array.from({ length: 128 }, (_, i) => ({ offset: 100 + i * 500, bpm: 120, count: (i % 4) + 1 }));
  return {
    id, title, artist: 'Fixture', bpm: 120, durationMs: 64000, beatGrid: grid,
    waveform: Array.from({ length: 900 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 20))),
    cues: [],
    structure: { mood: 'high', bank: 'hot', phrases: [{ index: 1, beat: 1, type: 'Intro' }, { index: 2, beat: 17, type: 'Chorus' }] },
  };
}

function status(id, overrides = {}) {
  return {
    playState: 3, isPlaying: true, trackBPM: 120, effectivePitch: 1, effectiveBpm: 120,
    isOnAir: false, isMaster: false, beat: 1, beatInMeasure: 1, trackId: id, ...overrides,
  };
}

function load(engine, id, now) {
  engine.setTrack(id, track(id, `Track ${id}`), now);
  engine.ingestStatus(id, status(id), now);
  engine.ingestPosition(id, { playhead: 5100, bpm: 120 }, now);
}

test('the playing deck is followed automatically when the other deck stops', () => {
  const engine = new ShowEngine({ layout: makeDemoLayout() });
  load(engine, 1, 1000);
  load(engine, 2, 1000);
  assert.equal(engine.tick(1100).active.deckId, 1);

  engine.ingestStatus(1, status(1, { playState: 5, isPlaying: false }), 1200);
  const frame = engine.tick(1300);
  assert.equal(frame.active.deckId, 2);
  assert.equal(frame.active.isPlaying, true);
});

test('cueing a stopped deck does not steal the show from the playing deck', () => {
  const engine = new ShowEngine({ layout: makeDemoLayout() });
  load(engine, 1, 1000);
  engine.ingestStatus(1, status(1, { isOnAir: true, isMaster: true }), 1100);
  load(engine, 2, 1000);
  engine.ingestStatus(2, status(2, { playState: 5, isPlaying: false }), 1200);
  engine.tick(1300);
  // A cue hit on the stopped deck: the playState/position jump changes, the
  // playing deck remains the automatic focus.
  engine.ingestPosition(2, { playhead: 18000, bpm: 120 }, 1400);
  engine.ingestStatus(2, status(2, { playState: 5, isPlaying: false }), 1400);
  const frame = engine.tick(1500);
  assert.equal(frame.active.deckId, 1);
});

test('two playing decks are blended into one show and both play states are visible', () => {
  const engine = new ShowEngine({ layout: makeDemoLayout() });
  load(engine, 1, 1000);
  load(engine, 2, 1000);
  const frame = engine.tick(1100);
  assert.equal(frame.blended, true);
  assert.equal(frame.active.blended, true);
  assert.equal(frame.active.deckCount, 2);
  assert.deepEqual(frame.active.deckIds, [1, 2]);
  assert.equal(frame.deckFrames.length, 2);
  assert.deepEqual(engine.displayDecks().map((d) => d.id), [1, 2]);

  engine.ingestStatus(1, status(1, { playState: 5, isPlaying: false }), 1200);
  const single = engine.tick(1300);
  assert.equal(single.active.deckId, 2);
  assert.ok(!single.active.blended, 'a paused deck must not tint the room');
  assert.equal(engine.displayDecks().length, 2, 'the touchscreen still watches both loaded decks');
});

test('L2 strobes red/blue, overrides a white wash and still yields to blackout', () => {
  const engine = new ShowEngine({ layout: makeDemoLayout() });
  load(engine, 1, 1000);
  engine.setStrobe(true);
  const a = engine.tick(1100);
  const b = engine.tick(1133);
  assert.equal(a.strobe, true);
  assert.equal(a.active.strobe, true);
  assert.ok(a.panels.every((p) => (
    (p.color[0] === 255 && p.color[1] === 0 && p.color[2] === 0)
    || (p.color[0] === 0 && p.color[1] === 0 && p.color[2] === 255)
  )));
  assert.notDeepEqual(a.panels[0].color, b.panels[0].color);

  engine.setWhiteout(true);
  const onWhite = engine.tick(1200);
  assert.equal(onWhite.strobe, true);
  assert.ok(onWhite.panels.some((p) => p.color[0] !== 255 || p.color[1] !== 255 || p.color[2] !== 255));

  engine.setSettings({ blackout: true });
  const dark = engine.tick(1300);
  assert.ok(!dark.strobe);
  assert.ok(dark.panels.every((p) => p.color.every((c) => c === 0)));
  engine.setSettings({ blackout: false });
  engine.setStrobe(false);
  engine.setWhiteout(false);
});

test('blending two decks averages panel colours, palettes and musical metadata', () => {
  const engine = new ShowEngine({ layout: makeDemoLayout() });
  const a = {
    at: 1,
    active: {
      deckId: 1, isPlaying: true, isOnAir: true, energy: 0.2,
      spectrum: { low: 0.2, mid: 0.4, high: 0.6 },
      amplitude: 0.25, amplitudeOnset: 0.1,
      onset: { low: 0.2, mid: 0.3, high: 0.4 },
      palette: [[0, 0, 0], [40, 40, 40]], look: 'ripple',
    },
    panels: [{ id: 'p1', color: [0, 0, 0] }, { id: 'p2', color: [100, 50, 0] }],
  };
  const b = {
    at: 1,
    active: {
      deckId: 2, isPlaying: true, isOnAir: false, energy: 0.8,
      spectrum: { low: 0.8, mid: 0.6, high: 0.2 },
      amplitude: 0.75, amplitudeOnset: 0.5,
      onset: { low: 0.8, mid: 0.7, high: 0.6 },
      palette: [[200, 200, 200], [240, 240, 240]], look: 'orbit',
    },
    panels: [{ id: 'p1', color: [200, 200, 200] }, { id: 'p2', color: [0, 0, 200] }],
  };
  const frame = engine.blendDeckFrames([a, b]);
  assert.deepEqual(frame.panels[0].color, [100, 100, 100]);
  assert.deepEqual(frame.active.palette[0], [100, 100, 100]);
  assert.equal(frame.active.energy, 0.5);
  assert.equal(frame.active.spectrum.low, 0.5);
  assert.equal(frame.active.amplitudeOnset, 0.3);
  assert.deepEqual(frame.active.deckIds, [1, 2]);
  assert.equal(frame.active.blended, true);
  assert.equal(frame.active.isOnAir, true);
});
