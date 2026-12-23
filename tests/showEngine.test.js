'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ShowEngine, THEMES, LOOK_NAMES, LOOP_STYLES } = require('../src/showEngine');
const { PAD_COLORS } = require('../src/anlz');
const { buildExtControlFrame } = require('../src/nanoleaf');
const { makeDemoLayout } = require('../src/layout');
const { hexToRgb } = require('../src/util');

function makeTrack() {
  const grid = Array.from({ length: 128 }, (_, i) => ({
    offset: 100 + i * 500, bpm: 120, count: (i % 4) + 1,
  }));
  return {
    id: 42, title: 'Test Signal', artist: 'Fixture', bpm: 120, durationMs: 64000,
    beatGrid: grid,
    waveform: Array.from({ length: 900 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 20))),
    cues: [
      { pad: 0, letter: 'A', time: grid[16].offset, type: 'cue', color: PAD_COLORS[0], name: 'Drop A' },
      { pad: 1, letter: 'B', time: grid[32].offset, type: 'cue', color: PAD_COLORS[1], name: 'Up B' },
    ],
    structure: {
      mood: 'high', bank: 'hot', endBeat: 120,
      phrases: [
        { index: 1, beat: 1, kind: 1, type: 'Intro', fill: false },
        { index: 2, beat: 17, kind: 5, type: 'Chorus', fill: true, fillBeat: 28 },
        { index: 3, beat: 33, kind: 2, type: 'Up', fill: false },
      ],
    },
  };
}

function makeSectionTrack(overrides = {}) {
  const grid = Array.from({ length: 256 }, (_, i) => ({
    offset: 100 + i * 500, bpm: 120, count: (i % 4) + 1,
  }));
  return {
    id: 77, title: 'Section Test', artist: 'Fixture', genre: 'House', bpm: 120,
    key: '8A', durationMs: 128000, beatGrid: grid,
    waveform: Array.from({ length: 900 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 20))),
    cues: [],
    structure: {
      mood: 'mid', bank: 'warm', endBeat: 200,
      phrases: [
        { index: 1, beat: 1, type: 'Intro', fill: false },
        { index: 2, beat: 17, type: 'Up', fill: true, fillBeat: 30 },
        { index: 3, beat: 33, type: 'Chorus', fill: false },
        { index: 4, beat: 57, type: 'Down', fill: false },
        { index: 5, beat: 73, type: 'Bridge', fill: false },
        { index: 6, beat: 89, type: 'Verse 1', fill: false },
        { index: 7, beat: 105, type: 'Up', fill: true, fillBeat: 118 },
        { index: 8, beat: 121, type: 'Chorus', fill: false },
        { index: 9, beat: 145, type: 'Outro', fill: false },
      ],
    },
    ...overrides,
  };
}

function makeCharacterTrack({
  genre, bpm, key, title = 'Character', bank = 'default', mood = 'high', id = 1,
}) {
  const grid = Array.from({ length: 256 }, (_, i) => ({
    offset: 100 + i * 500, bpm, count: (i % 4) + 1,
  }));
  return {
    id, title, artist: 'Fixture', genre, bpm, key, durationMs: 128000,
    beatGrid: grid,
    waveform: Array.from({ length: 900 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 20))),
    cues: [],
    structure: {
      mood, bank, endBeat: 200,
      phrases: [
        { index: 1, beat: 1, type: 'Intro', fill: false },
        { index: 2, beat: 33, type: 'Chorus', fill: false },
      ],
    },
  };
}

function makeEngine() {
  const engine = new ShowEngine({ layout: makeDemoLayout() });
  engine.setMode('sim');
  const events = [];
  engine.on('event', (e) => events.push(e));
  return { engine, events };
}

const playingStatus = (overrides = {}) => ({
  playState: 3, isPlaying: true, trackBPM: 120, effectivePitch: 1, effectiveBpm: 120,
  isOnAir: false, isMaster: false, beat: 1, beatInMeasure: 1, trackId: 42, ...overrides,
});

function beatOffset(grid, beat) {
  return grid[beat - 1].offset;
}

// Start a fresh engine at one exact position. Useful for comparing sections
// and looks without jump/spin detection interfering.
function frameAt(track, pos, { settings, layout, now = 1000 } = {}) {
  const engine = new ShowEngine({ layout: layout || makeDemoLayout(), settings });
  engine.setMode('sim');
  const events = [];
  engine.on('event', (e) => events.push(e));
  engine.setTrack(100, track, now);
  engine.ingestStatus(100, playingStatus({
    trackId: track.id, trackBPM: track.bpm, effectiveBpm: track.bpm, beat: 1,
  }), now);
  engine.ingestPosition(100, { playhead: pos, bpm: track.bpm }, now);
  const frame = engine.tick(now);
  return { engine, events, frame, now };
}

function frameDiff(a, b) {
  let diff = 0;
  for (let i = 0; i < Math.min(a.panels.length, b.panels.length); i++) {
    for (let k = 0; k < 3; k++) diff += Math.abs(a.panels[i].color[k] - b.panels[i].color[k]);
  }
  return diff;
}

function paletteDiff(a, b) {
  let diff = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    for (let k = 0; k < 3; k++) diff += Math.abs(Math.round(a[i][k]) - Math.round(b[i][k]));
  }
  return diff;
}

function assertFrameHealthy(frame) {
  assert.ok(Array.isArray(frame.panels) && frame.panels.length > 0);
  for (const p of frame.panels) {
    assert.equal(p.color.length, 3);
    for (const c of p.color) {
      assert.ok(Number.isFinite(c), 'panel channels must be finite');
      assert.ok(c >= 0 && c <= 255, 'panel channels must stay in 0..255');
    }
    assert.ok(p.color[0] + p.color[1] + p.color[2] > 0, 'active panels must be lit');
  }
  const unique = new Set(frame.panels.map((p) => p.color.join(',')));
  assert.ok(unique.size > 1, 'panels should vary in brightness/colour');
}

test('follows beat grid and detects a hot cue jump into Chorus plus the resulting drop', () => {
  const { engine, events } = makeEngine();
  const base = 100000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus(), base);
  engine.ingestPosition(100, { playhead: 100, bpm: 120 }, base);
  let now = base, pos = 100;
  for (let i = 0; i < 20; i++) {
    now += 50; pos += 50;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
  }
  assert.equal(events.filter((e) => e.type === 'cue').length, 0);
  const before = engine.tick(now);
  assert.equal(before.active.phrase, 'Intro');
  assert.ok(before.panels.length === 19);
  assert.ok(before.panels.every((p) => p.color.every((c) => c >= 0 && c <= 255)));
  assert.ok(before.active.look && LOOK_NAMES.includes(before.active.look));
  assert.equal(before.transition, 0, 'live frames should not add a 100ms fade');

  // Hit hot cue A, which sits exactly on the Chorus start.  Entering Chorus
  // is the drop; the hit also leaves a multi-beat cue accent.
  now += 50;
  engine.ingestPosition(100, { playhead: 8100, bpm: 120 }, now);
  const frame = engine.tick(now);
  const cue = events.find((e) => e.type === 'cue');
  assert.ok(cue, 'cue event expected');
  assert.equal(cue.cue.pad, 0);
  assert.equal(cue.cue.letter, 'A');
  const drops = events.filter((e) => e.type === 'drop');
  assert.equal(drops.length, 1);
  assert.equal(drops[0].phrase, 'Chorus');
  assert.equal(frame.active.phrase, 'Chorus');
  assert.equal(frame.active.drop, true);
  assert.equal(frame.transition, 0);

  const hold = engine.decks.get(100).dropHold;
  assert.ok(hold && hold.duration >= 3000, 'drop palette should hold for several seconds');
  const cueFlash = engine.decks.get(100).flashes.find((f) => f.kind === 'cue');
  assert.ok(cueFlash && cueFlash.duration >= 6 * 500, 'cue accent should last 6-8 beats');

  // The elevated drop palette holds while the Chorus continues.
  engine.ingestPosition(100, { playhead: 9100, bpm: 120 }, now + 1000);
  const later = engine.tick(now + 1000);
  assert.equal(later.active.phrase, 'Chorus');
  assert.equal(later.active.drop, true);
  engine.ingestPosition(100, { playhead: 13100, bpm: 120 }, now + 5000);
  const still = engine.tick(now + 5000);
  assert.equal(still.active.phrase, 'Chorus');
  assert.equal(still.active.drop, true);
  engine.ingestPosition(100, { playhead: 15100, bpm: 120 }, now + 7000);
  const gone = engine.tick(now + 7000);
  assert.equal(gone.active.phrase, 'Chorus');
  assert.equal(gone.active.drop, false);
});

test('Up is a build-up, not a drop, while cue B still registers', () => {
  const { engine, events } = makeEngine();
  const base = 120000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus(), base);
  engine.ingestPosition(100, { playhead: 100, bpm: 120 }, base);
  let now = base, pos = 100;
  for (let i = 0; i < 20; i++) {
    now += 50; pos += 50;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
  }
  now += 50;
  engine.ingestPosition(100, { playhead: 16100, bpm: 120 }, now);
  const frame = engine.tick(now);
  const cue = events.find((e) => e.type === 'cue');
  assert.ok(cue, 'cue event expected');
  assert.equal(cue.cue.pad, 1);
  assert.equal(cue.cue.letter, 'B');
  assert.equal(frame.active.phrase, 'Up');
  assert.equal(events.filter((e) => e.type === 'drop').length, 0);
  assert.equal(frame.active.drop, false);
  assert.ok(engine.decks.get(100).flashes.some((f) => f.kind === 'cue' && f.duration >= 3000));

  engine.ingestPosition(100, { playhead: 17100, bpm: 120 }, now + 1000);
  const later = engine.tick(now + 1000);
  assert.equal(later.active.phrase, 'Up');
  assert.ok(engine.decks.get(100).flashes.some((f) => f.kind === 'cue'),
    'cue accent should persist beyond the initial flash');
});

test('phrase events still fire for same-type transitions without duplicate drops', () => {
  const { engine, events } = makeEngine();
  const base = 130000;
  const track = makeTrack();
  track.structure = {
    mood: 'high', bank: 'hot', endBeat: 64,
    phrases: [
      { index: 1, beat: 1, type: 'Intro' },
      { index: 2, beat: 17, type: 'Chorus' },
      { index: 3, beat: 33, type: 'Chorus' },
      { index: 4, beat: 49, type: 'Up' },
    ],
  };
  engine.setTrack(100, track, base);
  engine.ingestStatus(100, playingStatus(), base);
  engine.ingestPosition(100, { playhead: 100, bpm: 120 }, base);
  let now = base, pos = 100;
  engine.tick(now);
  for (let i = 0; i < 5; i++) {
    now += 50; pos += 50;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
  }
  const phraseBase = events.filter((e) => e.type === 'phrase').length;
  // Enter the first Chorus: phrase + drop.
  now += 50;
  engine.ingestPosition(100, { playhead: 8100, bpm: 120 }, now);
  engine.tick(now);
  assert.equal(events.filter((e) => e.type === 'phrase').length, phraseBase + 1);
  assert.equal(events.filter((e) => e.type === 'drop').length, 1);
  // Advance past the jump counters, then enter the second Chorus phrase.
  for (let i = 0; i < 5; i++) {
    now += 50;
    engine.ingestPosition(100, { playhead: 8100 + 50 * (i + 1), bpm: 120 }, now);
    engine.tick(now);
  }
  now += 50;
  engine.ingestPosition(100, { playhead: 16100, bpm: 120 }, now);
  const frame = engine.tick(now);
  const phrases = events.filter((e) => e.type === 'phrase');
  assert.equal(phrases.length, phraseBase + 2);
  assert.equal(phrases[phrases.length - 1].phrase.type, 'Chorus');
  assert.equal(events.filter((e) => e.type === 'drop').length, 1, 'a same-type section change is not a new drop');
  assert.equal(frame.active.phrase, 'Chorus');
});

test('section choreography changes frames and the Up build-up increases energy', () => {
  const track = makeSectionTrack();
  const grid = track.beatGrid;
  const positions = {
    Intro: beatOffset(grid, 2),
    UpEarly: beatOffset(grid, 18),
    UpLate: beatOffset(grid, 31),
    Chorus: beatOffset(grid, 34),
    Down: beatOffset(grid, 58),
    Bridge: beatOffset(grid, 74),
    Verse: beatOffset(grid, 90),
    Outro: beatOffset(grid, 190),
  };
  const frames = {};
  for (const [name, pos] of Object.entries(positions)) {
    frames[name] = frameAt(track, pos).frame;
  }
  const expected = {
    Intro: 'Intro', UpEarly: 'Up', UpLate: 'Up', Chorus: 'Chorus',
    Down: 'Down', Bridge: 'Bridge', Verse: 'Verse 1', Outro: 'Outro',
  };
  for (const [name, type] of Object.entries(expected)) {
    assert.equal(frames[name].active.phrase, type, name);
  }
  for (const frame of Object.values(frames)) assertFrameHealthy(frame);

  // Up runs as a build-up: progress and fill both increase energy and chase.
  assert.ok(frames.UpEarly.active.phraseProgress < frames.UpLate.active.phraseProgress);
  assert.ok(frames.UpEarly.active.fillProgress < frames.UpLate.active.fillProgress);
  assert.ok(frames.UpLate.active.energy > frames.UpEarly.active.energy + 0.05);
  assert.equal(frames.UpEarly.active.phraseFill, true);
  assert.ok(frames.Chorus.active.energy > frames.Outro.active.energy);

  // Distinct section looks/brightness/palette orderings, not just a beat flash.
  assert.ok(frameDiff(frames.Intro, frames.Chorus) > 100);
  assert.ok(frameDiff(frames.UpEarly, frames.Down) > 100);
  assert.ok(frameDiff(frames.Bridge, frames.Verse) > 100);
  assert.ok(frameDiff(frames.Chorus, frames.Outro) > 100);

  // Patterns change by phrase/energy, while the track's base look stays fixed.
  const sectionLooks = new Set(Object.values(frames).map((f) => f.active.look));
  assert.ok(sectionLooks.size >= 3, 'sections should use multiple pattern types');
  for (const frame of Object.values(frames)) assert.equal(frame.active.baseLook, frames.Intro.active.baseLook);
  assert.equal(frames.UpEarly.active.look, 'helix');
  assert.ok(['storm', 'prism'].includes(frames.UpLate.active.look), 'fill should snap to a high-energy pattern');
  assert.equal(frames.Chorus.active.look, 'storm', 'a drop opens on the peak pattern');
});

test('Chorus, Verse and Bridge rotate pattern types mid-section', () => {
  const track = makeSectionTrack();
  const grid = track.beatGrid;
  const chorus = [33, 41, 49].map((b) => frameAt(track, beatOffset(grid, b)).frame.active.look);
  assert.deepEqual(chorus, ['storm', 'rain', 'shutter'], 'drop opens on Storm then moves through vertical patterns');
  const verseStart = beatOffset(grid, 89);
  const verse = [0, 8, 16].map((offset) => frameAt(track, verseStart + offset * 500).frame.active.look);
  assert.ok(new Set(verse).size >= 2, 'verse should change pattern across its bars');
  const bridgeStart = beatOffset(grid, 73);
  const bridge = [0, 8, 16].map((offset) => frameAt(track, bridgeStart + offset * 500).frame.active.look);
  assert.ok(new Set(bridge).size >= 2, 'bridge should rotate patterns');
});

test('vertical look families vary along Y using local panel coordinates', () => {
  const track = makeSectionTrack();
  const grid = track.beatGrid;
  // Same global x/y/radius/angle; only controller-local Y differs. If the
  // renderers used global coordinates, these panels would be identical.
  const layout = {
    panels: [
      { id: 1, x: 0, y: 0, localX: 0, localY: -0.8, radius: 0.6, angle: 0.5, controllerIndex: 0 },
      { id: 2, x: 0, y: 0, localX: 0, localY: 0.8, radius: 0.6, angle: 0.5, controllerIndex: 0 },
    ],
    width: 2, height: 2, radius: 1,
  };
  const probes = [
    ['scan', beatOffset(grid, 8)],
    ['rise', beatOffset(grid, 15)],
    ['rain', beatOffset(grid, 41)],
    ['wave', beatOffset(grid, 81)],
    ['shutter', beatOffset(grid, 49)],
  ];
  for (const [look, pos] of probes) {
    const { frame } = frameAt(track, pos, { layout });
    assert.equal(frame.active.look, look, `expected ${look} at ${pos}ms`);
    assert.notDeepEqual(frame.panels[0].color, frame.panels[1].color, `${look} should vary with local Y`);
    assertFrameHealthy(frame);
  }
  // Section programmes actually reach vertical families over the song.
  const looks = new Set();
  for (let beat = 1; beat <= 200; beat += 4) {
    looks.add(frameAt(track, beatOffset(grid, beat)).frame.active.look);
  }
  for (const look of ['scan', 'rise', 'rain', 'wave', 'shutter']) {
    assert.ok(looks.has(look), `${look} should appear in the section programme`);
  }
  // Fallback to global x/y when localX/localY are absent.
  const globalLayout = {
    panels: [
      { id: 1, x: 0, y: -0.8, radius: 0.6, angle: 0.5, controllerIndex: 0 },
      { id: 2, x: 0, y: 0.8, radius: 0.6, angle: 0.5, controllerIndex: 0 },
    ],
    width: 2, height: 2, radius: 1,
  };
  const fallback = frameAt(track, beatOffset(grid, 41), { layout: globalLayout }).frame;
  assert.equal(fallback.active.look, 'rain');
  assert.notDeepEqual(fallback.panels[0].color, fallback.panels[1].color);
});

test('vertical look families are selectable base looks for matching genres', () => {
  const cases = [
    ['Progressive House', 124, '8A', 'vivid', 'high', 'scan'],
    ['Trance', 140, '9A', 'club_1', 'high', 'rise'],
    ['Dubstep', 150, 'F', 'club_2', 'high', 'rain'],
    ['Funk', 105, 'D', 'warm', 'mid', 'wave'],
    ['Techno', 132, '11A', 'club_1', 'high', 'shutter'],
  ];
  for (const [genre, bpm, key, bank, mood, expected] of cases) {
    const track = makeCharacterTrack({
      genre, bpm, key, title: genre.toLowerCase(), bank, mood, id: 80,
    });
    const { frame } = frameAt(track, 600);
    assert.equal(frame.active.baseLook, expected, `${genre} should select ${expected}`);
  }
  // The original character picks are preserved.
  const ambient = makeCharacterTrack({ genre: 'Ambient', bpm: 82, key: '4A', title: 'Soft Horizon', bank: 'cool', mood: 'low', id: 51 });
  const hard = makeCharacterTrack({ genre: 'Hardstyle', bpm: 174, key: 'F#m', title: 'Neon Riot', bank: 'hot', mood: 'high', id: 52 });
  assert.equal(frameAt(ambient, 600).frame.active.baseLook, 'bloom');
  assert.equal(frameAt(hard, 600).frame.active.baseLook, 'storm');
});

test('spectrumHd is preferred and analysis onsets create deterministic transient accents', () => {
  const fill = (n, v) => Array.from({ length: n }, () => v);
  const makeHd = (spikeBand) => {
    const t = makeCharacterTrack({
      genre: 'Dubstep', bpm: 140, key: 'F', title: 'HD Onset', bank: 'club_2', mood: 'high', id: 70,
    });
    const count = 6400; // 128 s at 50 Hz
    const bands = { low: fill(count, 0.1), mid: fill(count, 0.1), high: fill(count, 0.1) };
    if (spikeBand) bands[spikeBand][1000] = 0.5; // exactly 20.0 s
    t.spectrumHd = bands;
    t.spectrumRate = 50;
    // Legacy spectrum differs so we can prove the HD source wins.
    t.spectrum = { low: fill(900, 0.05), mid: fill(900, 0.05), high: fill(900, 0.05) };
    return t;
  };
  const baseline = frameAt(makeHd(), 20000).frame;
  assert.equal(baseline.active.spectrumSource, 'spectrumHd');
  assert.equal(baseline.active.spectrum.low, 0.2);
  assert.equal(baseline.active.onset.low, 0);
  assert.equal(baseline.active.onset.mid, 0);
  assert.equal(baseline.active.onset.high, 0);

  for (const band of ['low', 'mid', 'high']) {
    const frame = frameAt(makeHd(band), 20000).frame;
    assert.equal(frame.active.spectrumSource, 'spectrumHd');
    assert.ok(frame.active.onset[band] > 0.5, `${band} onset should be detected at the spike`);
    assert.equal(frame.transition, 0, 'a strong transient should request a crisp transition');
    assert.ok(frameDiff(baseline, frame) > 100, `${band} onset should change the frame measurably`);
  }
  // Low and high hits are visibly different events (kick vs sparkle/shutter).
  const kick = frameAt(makeHd('low'), 20000).frame;
  const hat = frameAt(makeHd('high'), 20000).frame;
  assert.ok(frameDiff(kick, hat) > 100);

  // Same analysis and playhead => fully deterministic repeat.
  const first = frameAt(makeHd('low'), 20000).frame;
  const second = frameAt(makeHd('low'), 20000).frame;
  assert.equal(frameDiff(first, second), 0);
  assert.deepEqual(first.active.onset, second.active.onset);

  // No HD data falls back to the 900-point spectrum; malformed HD is ignored.
  const legacy = makeCharacterTrack({
    genre: 'Dubstep', bpm: 140, key: 'F', title: 'Legacy HD', bank: 'club_2', mood: 'high', id: 71,
  });
  legacy.spectrum = { low: fill(900, 0.25), mid: fill(900, 0.25), high: fill(900, 0.25) };
  assert.equal(frameAt(legacy, 20000).frame.active.spectrumSource, 'spectrum');
  const malformed = makeCharacterTrack({
    genre: 'Dubstep', bpm: 140, key: 'F', title: 'Bad HD', bank: 'club_2', mood: 'high', id: 72,
  });
  malformed.spectrumHd = { low: [], mid: null, high: [] };
  malformed.spectrum = { low: fill(900, 0.25), mid: fill(900, 0.25), high: fill(900, 0.25) };
  assert.equal(frameAt(malformed, 20000).frame.active.spectrumSource, 'spectrum');
});

test('each track has multiple section palettes, not one hue-shifted palette', () => {
  const { engine } = frameAt(makeSectionTrack(), 600);
  const p = engine.decks.get(100).palettes;
  assert.ok(p && p.base && p.peak && p.cool && p.warm);
  assert.ok(paletteDiff(p.base, p.peak) > 40);
  assert.ok(paletteDiff(p.base, p.cool) > 35);
  assert.ok(paletteDiff(p.base, p.warm) > 35);
  // The live frame uses the peak palette on a drop, different from an Intro.
  const { frame: intro } = frameAt(makeSectionTrack(), 600);
  const { frame: chorus } = frameAt(makeSectionTrack(), beatOffset(makeSectionTrack().beatGrid, 33));
  assert.ok(frameDiff(intro, chorus) > 100);
});

test('look selection is deterministic and different track characters choose different looks and palettes', () => {
  assert.ok(LOOK_NAMES.length >= 5);
  const ambient = makeCharacterTrack({ genre: 'Ambient', bpm: 82, key: '4A', title: 'Soft Horizon', bank: 'cool', mood: 'low', id: 51 });
  const hard = makeCharacterTrack({ genre: 'Hardstyle', bpm: 174, key: 'F#m', title: 'Neon Riot', bank: 'hot', mood: 'high', id: 52 });
  const a = frameAt(ambient, 600);
  const b = frameAt(hard, 600);
  const lookA = a.frame.active.look;
  const lookB = b.frame.active.look;
  const baseA = a.engine.decks.get(100).baseLook;
  const baseB = b.engine.decks.get(100).baseLook;
  assert.ok(LOOK_NAMES.includes(lookA));
  assert.ok(LOOK_NAMES.includes(lookB));
  assert.equal(baseA, 'bloom');
  assert.equal(baseB, 'storm');
  assert.notEqual(baseA, baseB);

  const palA = a.engine.decks.get(100).palette;
  const palB = b.engine.decks.get(100).palette;
  assert.ok(paletteDiff(palA, palB) > 20, 'palettes should differ per track');
  assert.notEqual(a.engine.decks.get(100).paletteTheme, b.engine.decks.get(100).paletteTheme);

  // Same track => same pattern at the same position and same palette.
  const again = frameAt(ambient, 600);
  assert.equal(again.frame.active.look, lookA);
  assert.equal(again.engine.decks.get(100).baseLook, baseA);
  assert.equal(paletteDiff(again.engine.decks.get(100).palette, palA), 0);

  // frame.active.look/baseLook and public state make the selection visible.
  const state = a.engine.publicState();
  assert.equal(state.decks.find((d) => d.id === 100).look, lookA);
  assert.equal(state.look, lookA);
  assert.equal(state.decks.find((d) => d.id === 100).baseLook, baseA);
  assert.equal(state.baseLook, baseA);
  // Even before the first tick, a loaded deck exposes its selected base look.
  const preload = new ShowEngine({ layout: makeDemoLayout() });
  preload.setMode('sim');
  preload.setTrack(100, ambient, 1000);
  assert.equal(preload.publicState().decks.find((d) => d.id === 100).look, baseA);
  assert.equal(preload.publicState().look, baseA);
  assert.equal(preload.publicState().baseLook, baseA);
});

test('manual themes override per-track palettes; auto palettes vary by title/key', () => {
  const a = { ...makeSectionTrack(), id: 71, title: 'Alpha', key: '1A' };
  const b = { ...makeSectionTrack(), id: 72, title: 'Beta', key: '9B' };
  const autoA = frameAt(a, 600).engine;
  const autoB = frameAt(b, 600).engine;
  assert.ok(paletteDiff(autoA.decks.get(100).palette, autoB.decks.get(100).palette) > 20);

  const solar = THEMES.solar.colors.map(hexToRgb);
  const manualA = frameAt(a, 600, { settings: { theme: 'solar' } }).engine;
  const manualB = frameAt(b, 600, { settings: { theme: 'solar' } }).engine;
  assert.equal(manualA.decks.get(100).paletteTheme, 'solar');
  assert.equal(manualA.decks.get(100).paletteManual, true);
  assert.deepEqual(manualA.decks.get(100).palette, solar);
  assert.deepEqual(manualB.decks.get(100).palette, solar);

  manualA.setSettings({ theme: 'auto' });
  assert.equal(manualA.decks.get(100).paletteManual, false);
  assert.equal(manualA.decks.get(100).paletteTheme, 'ember');
});

test('spectrum bands modulate the frame, sample the current position, and fall back cleanly', () => {
  const fill = (v) => Array.from({ length: 900 }, () => v);
  const makeSpectrum = (low, mid, high) => {
    const t = makeCharacterTrack({
      genre: 'Techno', bpm: 130, key: '9A', title: 'Spectrum Test', bank: 'club_1', mood: 'high', id: 61,
    });
    t.spectrum = { low, mid, high };
    return t;
  };
  const zero = fill(0);
  const lowOnly = frameAt(makeSpectrum(fill(0.5), zero, zero), 20000).frame;
  const midOnly = frameAt(makeSpectrum(zero, fill(0.5), zero), 20000).frame;
  const highOnly = frameAt(makeSpectrum(zero, zero, fill(0.5)), 20000).frame;
  const zeroFrame = frameAt(makeSpectrum(zero, zero, zero), 20000).frame;

  assert.equal(lowOnly.active.spectrumSource, 'spectrum');
  // Real T7 arrays top out around 0.5; the engine applies a 2x band gain.
  assert.equal(lowOnly.active.spectrum.low, 1);
  assert.equal(midOnly.active.spectrum.mid, 1);
  assert.equal(highOnly.active.spectrum.high, 1);
  assert.ok(frameDiff(lowOnly, midOnly) > 200);
  assert.ok(frameDiff(lowOnly, zeroFrame) > 200);
  assert.ok(frameDiff(highOnly, zeroFrame) > 100);
  assert.equal(lowOnly.active.look, zeroFrame.active.look);

  // The 900-point arrays are sampled at the current track position.
  const steppedLow = Array.from({ length: 900 }, (_, i) => (i < 450 ? 0.1 : 0.5));
  const stepped = makeSpectrum(steppedLow, fill(0), fill(0));
  const early = frameAt(stepped, Math.floor(0.1 * stepped.durationMs)).frame;
  const late = frameAt(stepped, Math.floor(0.9 * stepped.durationMs)).frame;
  assert.ok(early.active.spectrum.low < 0.3);
  assert.ok(late.active.spectrum.low > 0.9);

  // Missing or malformed spectrum falls back to waveform, then energy.
  const waveformTrack = makeCharacterTrack({
    genre: 'Techno', bpm: 130, key: '9A', title: 'Fallback', bank: 'club_1', mood: 'high', id: 62,
  });
  const waveformFrame = frameAt(waveformTrack, 20000).frame;
  assert.equal(waveformFrame.active.spectrumSource, 'waveform');
  assertFrameHealthy(waveformFrame);

  const noWave = makeCharacterTrack({
    genre: 'Techno', bpm: 130, key: '9A', title: 'No Wave', bank: 'club_1', mood: 'high', id: 63,
  });
  delete noWave.waveform;
  const energyFrame = frameAt(noWave, 20000).frame;
  assert.equal(energyFrame.active.spectrumSource, 'energy');
  assertFrameHealthy(energyFrame);

  const malformed = makeCharacterTrack({
    genre: 'Techno', bpm: 130, key: '9A', title: 'Malformed', bank: 'club_1', mood: 'high', id: 64,
  });
  malformed.spectrum = { low: [], mid: null, high: 'nope' };
  const malformedFrame = frameAt(malformed, 20000).frame;
  assert.equal(malformedFrame.active.spectrumSource, 'waveform');
  assertFrameHealthy(malformedFrame);
});

test('multiple controller groups share a look but shift phase/hue', () => {
  const baseLayout = makeDemoLayout();
  const p0 = baseLayout.panels[0];
  const layout = {
    ...baseLayout,
    panels: [
      { ...p0, id: 1, radius: 0.5, angle: 0.3, x: 0.5, y: 0.3, controllerIndex: 0 },
      { ...p0, id: 2, radius: 0.5, angle: 0.3, x: 0.5, y: 0.3, controllerIndex: 1 },
    ],
  };
  const { frame } = frameAt(makeSectionTrack(), 600, { layout });
  assert.equal(frame.panels.length, 2);
  assert.notDeepEqual(frame.panels[0].color, frame.panels[1].color);
  assertFrameHealthy(frame);
});

test('detects a sustained spinback and does not spam phrase changes during it', () => {
  const { engine, events } = makeEngine();
  const base = 200000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus({ beat: 40 }), base);
  let now = base, pos = 100 + 39 * 500; // beat 40, inside Up
  engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
  engine.tick(now);
  for (let i = 0; i < 10; i++) { now += 50; pos += 50; engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now); engine.tick(now); }
  const phraseEventsBefore = events.filter((e) => e.type === 'phrase').length;
  // Move backwards faster than real time, as a hand spin would.
  for (let i = 0; i < 5; i++) { now += 40; pos -= 80; engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now); engine.tick(now); }
  assert.ok(events.some((e) => e.type === 'spinStart'));
  assert.equal(engine.decks.get(100).spin.active, true);
  assert.ok(engine.currentFrame.active.spin);
  assert.equal(engine.currentFrame.transition, 0);
  assert.equal(events.filter((e) => e.type === 'phrase').length, phraseEventsBefore);
  // Let go and resume forward playback.
  for (let i = 0; i < 5; i++) { now += 50; pos += 50; engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now); engine.tick(now); }
  assert.ok(events.some((e) => e.type === 'spinEnd'));
  assert.equal(engine.decks.get(100).spin.active, false);
});

test('backspin strobes through multiple colours every frame', () => {
  const { engine, events } = makeEngine();
  const base = 250000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus({ beat: 40 }), base);
  let now = base, pos = 100 + 39 * 500;
  engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
  engine.tick(now);
  for (let i = 0; i < 6; i++) {
    now += 50; pos += 50;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
  }
  for (let i = 0; i < 5; i++) {
    now += 40; pos -= 80;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
  }
  assert.ok(events.some((e) => e.type === 'spinStart'));
  const first = engine.tick(now + 100);
  const firstColors = new Set(first.panels.map((p) => p.color.join(',')));
  assert.ok(firstColors.size >= 3, 'a spin back must strobe several colours at once');
  assert.equal(first.transition, 0);
  const second = engine.tick(now + 200);
  assert.ok(frameDiff(first, second) > 0, 'spin strobe must change from one frame to the next');
  assertFrameHealthy(second);
});

test('loop lengths map to distinct strobe colours (1/8, 1/4, 1/3, 1/2, 3/4, 1)', () => {
  const wanted = ['1/8', '1/4', '1/3', '1/2', '3/4', '1'];
  const styles = LOOP_STYLES.filter((s) => wanted.includes(s.label));
  assert.equal(styles.length, wanted.length);
  assert.equal(new Set(styles.map((s) => s.color)).size, wanted.length, 'every loop value needs its own colour');
  for (const style of styles) {
    const { engine, events } = makeEngine();
    const base = 500000;
    engine.setTrack(100, makeTrack(), base);
    engine.ingestStatus(100, playingStatus(), base);
    let now = base, pos = 1950;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
    for (let i = 0; i < 4; i++) {
      now += 30; pos += 30;
      engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
      engine.tick(now);
    }
    engine.ingestStatus(100, playingStatus({ playState: 4 }), now + 10);
    const loopStart = 2000;
    const loopMs = 500 * style.beats;
    let loopPos = loopStart;
    engine.ingestPosition(100, { playhead: loopPos, bpm: 120 }, now + 10);
    now += 10;
    for (let i = 0; i < 20; i++) {
      now += 30;
      loopPos += 30;
      if (loopPos >= loopStart + loopMs) loopPos -= loopMs;
      engine.ingestPosition(100, { playhead: loopPos, bpm: 120 }, now);
      engine.tick(now);
    }
    const d = engine.decks.get(100);
    assert.equal(d.loop.value, style.label, `expected loop ${style.label}`);
    assert.equal(d.loop.color, style.color);
    assert.ok(d.loop.beats > 0);
    const expectedHz = Math.min(15, 1000 / (500 * style.beats));
    assert.ok(Math.abs(d.loop.strobeHz - expectedHz) < 0.001, `${style.label} strobe rate`);
    assert.ok(d.loop.strobeHz >= 1.5 && d.loop.strobeHz <= 15);
    assert.ok(events.some((e) => e.type === 'loopSize' && e.value === style.label));
    const frame = engine.tick(now + 50);
    assert.equal(frame.active.loopValue, style.label);
    assert.equal(frame.active.loopColor, style.color);
    assert.equal(frame.transition, 0, 'loop strobe frames must be crisp');
    const anchor = d.loop.lastWrapAt || d.loop.since;
    const period = 1000 / d.loop.strobeHz;
    const onColor = engine.tick(anchor + period * 0.25).panels[0].color.join(',');
    const offColor = engine.tick(anchor + period * 0.75).panels[0].color.join(',');
    assert.notEqual(onColor, offColor, 'loop strobe must alternate on and off');
  }
});

test('loop strobe re-syncs to each playhead wrap', () => {
  const { engine } = makeEngine();
  const base = 600000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus(), base);
  let now = base, pos = 1950;
  engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
  engine.tick(now);
  for (let i = 0; i < 4; i++) {
    now += 30; pos += 30;
    engine.ingestPosition(100, { playhead: pos, bpm: 120 }, now);
    engine.tick(now);
  }
  engine.ingestStatus(100, playingStatus({ playState: 4 }), now + 10);
  const loopStart = 2000;
  const loopMs = 250; // 1/2 beat at 120 BPM
  let loopPos = loopStart;
  engine.ingestPosition(100, { playhead: loopPos, bpm: 120 }, now + 10);
  now += 10;
  for (let i = 0; i < 20; i++) {
    now += 30;
    loopPos += 30;
    if (loopPos >= loopStart + loopMs) loopPos -= loopMs;
    engine.ingestPosition(100, { playhead: loopPos, bpm: 120 }, now);
    engine.tick(now);
  }
  const d = engine.decks.get(100);
  assert.equal(d.loop.value, '1/2');
  assert.ok(d.loop.lastWrapAt > 0);
  const period = 1000 / d.loop.strobeHz;
  const sum = (frame) => frame.panels.reduce((n, p) => n + p.color[0] + p.color[1] + p.color[2], 0);
  const afterWrap = sum(engine.tick(d.loop.lastWrapAt + 1));
  const midCycle = sum(engine.tick(d.loop.lastWrapAt + period * 0.75));
  assert.ok(afterWrap > midCycle, 'loop strobe should flash after the playhead wraps');
});

test('tracks loop state, pause state and blackout', () => {
  const { engine, events } = makeEngine();
  const base = 300000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus(), base);
  engine.ingestPosition(100, { playhead: 100, bpm: 120 }, base);
  engine.tick(base);
  engine.ingestStatus(100, playingStatus({ playState: 4 }), base + 100);
  assert.ok(events.some((e) => e.type === 'loopStart'));
  assert.ok(engine.tick(base + 100).active.loop);
  engine.ingestStatus(100, playingStatus({ playState: 3 }), base + 200);
  assert.ok(events.some((e) => e.type === 'loopEnd'));
  engine.ingestStatus(100, playingStatus({ playState: 5, isPlaying: false }), base + 300);
  const paused = engine.tick(base + 300);
  assert.equal(paused.active.isPlaying, false);
  const lit = paused.panels.reduce((n, p) => n + p.color[0] + p.color[1] + p.color[2], 0);
  engine.setSettings({ blackout: true });
  const dark = engine.tick(base + 310);
  assert.equal(dark.panels.reduce((n, p) => n + p.color[0] + p.color[1] + p.color[2], 0), 0);
  assert.ok(lit > 0);
});

test('falls back to beat/status interpolation on players without absolute position packets', () => {
  const { engine, events } = makeEngine();
  const base = 400000;
  engine.setTrack(100, makeTrack(), base);
  engine.ingestStatus(100, playingStatus({ beat: 1 }), base);
  engine.tick(base);
  // No position packets: a later status packet in the same beat should
  // still advance smoothly from the grid anchor.
  const p1 = engine.tick(base + 150).active.positionMs;
  assert.ok(p1 > 100 && p1 < 300);
  engine.ingestStatus(100, playingStatus({ beat: 2, beatInMeasure: 2 }), base + 500);
  const p2 = engine.tick(base + 500).active.positionMs;
  assert.ok(p2 >= 600 && p2 < 750);
  // A hot cue dropping at beat 17 is identified from the grid and cue data.
  engine.ingestStatus(100, playingStatus({ beat: 17, beatInMeasure: 1 }), base + 600);
  assert.ok(events.some((e) => e.type === 'cue' && e.cue.pad === 0));
});

test('Nanoleaf extControl v1 frames use 1-byte ids for NL22 Light Panels', () => {
  // Protocol v1: 1-byte count, then 7 bytes per panel (id, nFrames=1, R G B W, transition).
  // Light Panels get this frame on UDP 60221; Shapes/Canvas use v2 on 60222.
  const frame = buildExtControlFrame([56, 41], [[255, 0, 0], [0, 128, 255]], 1, 'v1');
  assert.equal(frame.length, 1 + 2 * 7);
  assert.equal(frame[0], 2);
  assert.equal(frame[1], 56); // panel id
  assert.equal(frame[2], 1); // nFrames
  assert.equal(frame[3], 255);
  assert.equal(frame[4], 0);
  assert.equal(frame[5], 0);
  assert.equal(frame[6], 0); // white
  assert.equal(frame[7], 1); // transition
  assert.equal(frame[8], 41);
  assert.equal(frame[10], 0);
  assert.equal(frame[11], 128);
  assert.equal(frame[12], 255);
  assert.equal(frame[14], 1);
});

test('Nanoleaf extControl v2 frames use 8-byte panel entries', () => {
  const frame = buildExtControlFrame([1, 2, 3], [[255, 0, 0], [0, 128, 255], [9, 8, 7]], 1);
  assert.equal(frame.length, 2 + 3 * 8);
  assert.equal(frame.readUInt16BE(0), 3);
  assert.equal(frame.readUInt16BE(2), 1);
  assert.equal(frame[4], 255);
  assert.equal(frame[5], 0);
  assert.equal(frame[6], 0);
  assert.equal(frame[7], 0); // white
  assert.equal(frame.readUInt16BE(8), 1); // transition in 0.1 s units
  assert.equal(frame.readUInt16BE(10), 2);
  assert.equal(frame[12], 0);
  assert.equal(frame[13], 128);
  assert.equal(frame[14], 255);
  assert.equal(frame.readUInt16BE(16), 1);
  assert.equal(frame.readUInt16BE(18), 3);
  assert.equal(frame.readUInt16BE(24), 1);
});

test('amplitude-driven families rotate pattern every bar inside a phrase', () => {
  const track = makeSectionTrack();
  const grid = track.beatGrid;
  const chorus = [33, 37, 41, 45, 49, 53].map((b) => (
    frameAt(track, beatOffset(grid, b)).frame.active.look
  ));
  // The original anchors survive, while the in-between bars now change.
  assert.equal(chorus[0], 'storm');
  assert.equal(chorus[2], 'rain');
  assert.equal(chorus[4], 'shutter');
  assert.notEqual(chorus[1], chorus[0]);
  assert.notEqual(chorus[1], chorus[2]);
  assert.notEqual(chorus[3], chorus[2]);
  assert.notEqual(chorus[3], chorus[4]);
  assert.notEqual(chorus[5], chorus[4]);

  for (const look of ['spiral', 'orbit', 'tunnel', 'bars', 'starburst', 'diagonal', 'zigzag']) {
    assert.ok(LOOK_NAMES.includes(look), `${look} should be a registered look family`);
  }
  const seen = new Set();
  for (let beat = 1; beat <= 200; beat += 1) {
    seen.add(frameAt(track, beatOffset(grid, beat)).frame.active.look);
  }
  const newFamilies = ['spiral', 'orbit', 'tunnel', 'bars', 'starburst', 'diagonal', 'zigzag'];
  assert.ok(newFamilies.every((look) => seen.has(look)), 'phrase programmes should reach every new family');
});

test('overview waveform amplitude is read alongside spectrum and drives the pattern', () => {
  const make = (amp) => {
    const track = makeSectionTrack();
    track.waveform = Array.from({ length: 900 }, () => amp);
    track.spectrum = {
      low: Array.from({ length: 900 }, () => 0.25),
      mid: Array.from({ length: 900 }, () => 0.25),
      high: Array.from({ length: 900 }, () => 0.25),
    };
    return track;
  };
  const pos = beatOffset(makeSectionTrack().beatGrid, 37);
  const high = frameAt(make(1.0), pos).frame;
  const low = frameAt(make(0.05), pos).frame;
  assert.equal(high.active.spectrumSource, 'spectrum');
  assert.equal(high.active.amplitudeSource, 'waveform');
  assert.ok(high.active.amplitude > 0.9);
  assert.ok(low.active.amplitude < 0.15);
  // Amplitude chooses different pattern families at the same phrase position.
  assert.notEqual(high.active.look, low.active.look);
  assert.ok(frameDiff(high, low) > 100, 'waveform amplitude should visibly change the frame');
});

test('white wash overrides the show and blackout still wins', () => {
  const track = makeSectionTrack();
  const grid = track.beatGrid;
  const { engine } = frameAt(track, beatOffset(grid, 41));
  engine.setWhiteout(true);
  const white = engine.tick(1050);
  assert.equal(white.whiteout, true);
  assert.equal(white.active.whiteout, true);
  assert.deepEqual(white.panels[0].color, [255, 255, 255]);
  assert.ok(white.panels.every((p) => p.color.every((c) => c === 255)));
  assert.equal(engine.publicState().whiteout, true);

  engine.setWhiteout(false);
  const restored = engine.tick(1100);
  assert.equal(restored.whiteout, false);
  assert.equal(restored.active.whiteout, false);
  assert.ok(restored.panels.some((p) => p.color.some((c) => c !== 255)), 'normal show should return');

  engine.setSettings({ blackout: true });
  engine.setWhiteout(true);
  const dark = engine.tick(1150);
  assert.ok(dark.panels.every((p) => p.color.every((c) => c === 0)), 'blackout must override white wash');
  engine.setSettings({ blackout: false });
  engine.setWhiteout(false);
});

test('Govee white wash drives every fixture white and respects blackout', () => {
  const { GoveeService } = require('../src/govee');
  const service = new GoveeService({
    enabled: true,
    devices: [{ ip: '10.0.0.238', name: 'sticks' }],
  });
  service.started = true;
  const colors = [];
  service._turn = () => true;
  service._brightness = () => true;
  service._color = (ip, rgb) => { colors.push(rgb); return true; };

  service.applyFrame({ whiteout: true, active: null, panels: [] }, 1000, {});
  assert.deepEqual(colors[colors.length - 1], [255, 255, 255]);
  assert.equal(service.output.mode, 'white');

  colors.length = 0;
  const device = [...service.devices.values()][0];
  device.on = true;
  service.applyFrame({ whiteout: true, active: null, panels: [] }, 2000, { blackout: true });
  assert.equal(colors.length, 0, 'blackout should suppress the white wash');
});


test('manual VJ mode only takes over when idle or Pro DJ Link is down', () => {
  const { engine } = makeEngine();
  const base = 1_200_000;
  engine.setProlinkConnected(true);
  engine.setManualInput({ x: 1, y: 0, engaged: true, at: base });
  let frame = engine.tick(base);
  assert.equal(frame.manual?.active, true, 'idle show becomes manual');
  assert.equal(frame.active, null);
  assert.ok(frame.panels.some((p) => p.color.some((c) => c > 0)));
  assert.equal(frame.transition, 0);

  engine.setTrack(100, makeTrack(), base + 100);
  engine.ingestStatus(100, playingStatus(), base + 100);
  engine.ingestPosition(100, { playhead: 100, bpm: 120 }, base + 100);
  engine.setManualInput({ x: 1, y: 0, engaged: true, at: base + 200 });
  frame = engine.tick(base + 200);
  assert.ok(!frame.manual, 'playback takes priority over the manual stick');
  assert.equal(frame.active.title, 'Test Signal');

  engine.setProlinkConnected(false);
  engine.setManualInput({ x: 0, y: 1, engaged: true, at: base + 300 });
  frame = engine.tick(base + 300);
  assert.equal(frame.manual?.active, true, 'disconnected Pro DJ Link frees the stick');

  engine.setWhiteout(true);
  engine.setManualInput({ x: 0, y: 1, engaged: true, at: base + 400 });
  frame = engine.tick(base + 400);
  assert.ok(!frame.manual, 'white wash still overrides the manual show');
});

test('manual show flows with the stick and cycles its look families', () => {
  const { engine } = makeEngine();
  const base = 1_300_000;
  engine.setProlinkConnected(false);
  let now = base;
  let frame = null;
  for (let i = 0; i < 90; i++) {
    engine.setManualInput({ x: 0, y: 1, engaged: true, at: now });
    frame = engine.tick(now);
    now += 50;
  }
  assert.equal(frame.manual?.active, true);
  assert.ok(frame.manual.speed > 0.9);
  assert.ok(frame.manual.palette.length >= 4);
  assert.ok(frame.panels.length > 1);
  const unique = new Set(frame.panels.map((p) => p.color.join(',')));
  assert.ok(unique.size > 1, 'manual rainbow varies across fixtures');
  assert.notEqual(frame.manual.look, 'ripple', 'manual travel cycles the look library');
  assert.ok(LOOK_NAMES.includes(frame.manual.look));
  assert.equal(frame.transition, 0);
});

test('manual energy follows the show intensity setting', () => {
  const { engine } = makeEngine();
  const base = 1_400_000;
  engine.setProlinkConnected(false);
  engine.settings.intensity = 0.25;
  engine.setManualInput({ x: 1, y: 0, engaged: true, at: base });
  const frame = engine.tick(base);
  assert.equal(frame.manual?.active, true);
  assert.ok(Math.abs(frame.manual.energy - 0.25) < 0.001);
});

test('manual show cycles every look family along its travel', () => {
  const { engine } = makeEngine();
  const base = 1_500_000;
  engine.setProlinkConnected(false);
  const seen = new Set();
  let now = base;
  for (let i = 0; i < 400; i++) {
    engine.setManualInput({ x: 1, y: 0, engaged: true, at: now });
    const frame = engine.tick(now);
    if (frame.manual?.active) seen.add(frame.manual.look);
    now += 100;
  }
  assert.deepEqual([...seen].sort(), [...LOOK_NAMES].sort());
});
