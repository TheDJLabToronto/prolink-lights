'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseAnlz, loadAnalysisFromBase, selectBands, beatToMs } = require('../src/anlz');
const { normalizeTrack } = require('../src/library');

const XOR_MASK = Buffer.from('cbe1eefae5eeadeee9d2e9ebe1e9f3e8e9f4e1', 'hex');

function makeTag(type, content, lenHeader = 24) {
  const head = Buffer.alloc(12);
  head.write(type, 0, 4, 'ascii');
  head.writeUInt32BE(lenHeader, 4);
  head.writeUInt32BE(12 + content.length, 8);
  return Buffer.concat([head, content]);
}

function pssiContent(entries, mood = 1, bank = 0, endBeat = 64) {
  const content = Buffer.alloc(20 + entries.length * 24);
  content.writeUInt32BE(24, 0);
  content.writeUInt16BE(entries.length, 4);
  content.writeUInt16BE(mood, 6);
  content.writeUInt16BE(endBeat, 14);
  content.writeUInt8(bank, 18);
  entries.forEach((e, i) => {
    const o = 20 + i * 24;
    content.writeUInt16BE(i + 1, o);
    content.writeUInt16BE(e.beat, o + 2);
    content.writeUInt16BE(e.kind, o + 4);
    content.writeUInt8(e.fill ? 1 : 0, o + 21);
    content.writeUInt16BE(e.fillBeat || 0, o + 22);
  });
  return content;
}

function pssiTag(entries, opts) {
  const content = pssiContent(entries, opts.mood, opts.bank, opts.endBeat);
  const tag = makeTag('PSSI', content, 32);
  // rekordbox 7 masks everything after byte 17 in exports.
  const lenEntries = entries.length;
  for (let x = 0; x < tag.length - 18; x++) {
    tag[18 + x] ^= (XOR_MASK[x % XOR_MASK.length] + lenEntries) & 0xff;
  }
  return tag;
}

function pco2Entry(hotCue, type, time, { loopTime = -1, rgb = [0, 0, 0], comment = '', colorCode = 0 } = {}) {
  const commentBytes = Buffer.from(comment, 'utf16le');
  // UTF-16BE for the comment.
  const be = Buffer.alloc(commentBytes.length);
  for (let i = 0; i + 1 < commentBytes.length; i += 2) {
    be[i] = commentBytes[i + 1]; be[i + 1] = commentBytes[i];
  }
  const entry = Buffer.alloc(48 + be.length);
  entry.write('PCP2', 0, 4, 'ascii');
  entry.writeUInt32BE(12, 4);
  entry.writeUInt32BE(entry.length, 8);
  entry.writeUInt32BE(hotCue, 12);
  entry.writeUInt8(type, 16);
  entry.writeUInt32BE(time, 20);
  entry.writeInt32BE(loopTime, 24);
  entry.writeUInt32BE(be.length, 40);
  be.copy(entry, 44);
  let tail = 44 + be.length;
  entry.writeUInt8(colorCode, tail);
  entry.writeUInt8(rgb[0], tail + 1);
  entry.writeUInt8(rgb[1], tail + 2);
  entry.writeUInt8(rgb[2], tail + 3);
  return entry;
}

function pco2Tag(entries) {
  const content = Buffer.alloc(8 + entries.reduce((n, e) => n + e.length, 0));
  content.writeUInt32BE(1, 0); // hot cue list
  content.writeUInt16BE(entries.length, 4);
  content.writeUInt16BE(0, 6);
  let o = 8;
  for (const e of entries) { e.copy(content, o); o += e.length; }
  return makeTag('PCO2', content, 20);
}

function pqiContent(beats) {
  const content = Buffer.alloc(12 + beats.length * 8);
  content.writeUInt32BE(0x00080000, 4);
  content.writeUInt32BE(beats.length, 8);
  beats.forEach((b, i) => {
    const o = 12 + i * 8;
    content.writeUInt16BE((i % 4) + 1, o);
    content.writeUInt16BE(Math.round(b.bpm * 100), o + 2);
    content.writeUInt32BE(b.time, o + 4);
  });
  return content;
}

function makeAnlz(tags) {
  const body = Buffer.concat(tags);
  const header = Buffer.alloc(28);
  header.write('PMAI', 0, 4, 'ascii');
  header.writeUInt32BE(28, 4);
  header.writeUInt32BE(28 + body.length, 8);
  return Buffer.concat([header, body]);
}

// PWV7 has a 24-byte tag header, PWV6 a 20-byte one. Both then store
// lenEntryBytes=3, lenEntries, and 3 raw band bytes per entry.
function bandTag(type, entries, { entryBytes = 3, headerLen = type === 'PWV7' ? 24 : 20 } = {}) {
  const content = Buffer.alloc((headerLen - 12) + entries.length * entryBytes);
  content.writeUInt32BE(entryBytes, 0);
  content.writeUInt32BE(entries.length, 4);
  if (headerLen - 12 >= 12) content.writeUInt32BE(0, 8);
  const start = headerLen - 12;
  entries.forEach((entry, i) => {
    for (let j = 0; j < 3; j++) content[start + i * entryBytes + j] = entry[j] ?? 0;
  });
  return makeTag(type, content, headerLen);
}

function findTag(buf, type) {
  let i = buf.readUInt32BE(4);
  while (i + 12 <= buf.length) {
    const lenTag = buf.readUInt32BE(i + 8);
    if (buf.subarray(i, i + 4).toString('ascii') === type) return buf.subarray(i, i + lenTag);
    if (!lenTag || lenTag < 12) break;
    i += lenTag;
  }
  return null;
}

test('parses beat grid, masked phrase analysis, hot cues and waveform', () => {
  const beats = [
    { time: 100, bpm: 120 }, { time: 600, bpm: 120 }, { time: 1100, bpm: 120 }, { time: 1600, bpm: 120 },
  ];
  const pssi = pssiTag([
    { beat: 1, kind: 1 }, { beat: 17, kind: 2, fill: true, fillBeat: 30 }, { beat: 33, kind: 5 }, { beat: 49, kind: 6 },
  ], { mood: 1, bank: 3, endBeat: 64 });
  const pco2 = pco2Tag([
    pco2Entry(1, 1, 1000, { rgb: [55, 245, 140], comment: 'Intro', colorCode: 1 }),
    pco2Entry(2, 2, 8100, { loopTime: 9100, rgb: [255, 159, 28], comment: 'Drop', colorCode: 2 }),
    pco2Entry(0, 1, 100, { colorCode: 0 }),
  ]);
  // PWV5: 2-byte entries, 5-bit height in bits 6..2.
  const wf = Buffer.alloc(12 + 64 * 2);
  wf.writeUInt32BE(2, 0); wf.writeUInt32BE(64, 4);
  for (let i = 0; i < 64; i++) wf.writeUInt16BE((((i % 31) + 1) & 0x1f) << 2, 12 + i * 2);
  const buf = makeAnlz([
    makeTag('PQTZ', pqiContent(beats)),
    pssi,
    pco2,
    makeTag('PWV5', wf, 24),
  ]);
  const a = parseAnlz(buf);
  assert.equal(a.beatGrid.length, 4);
  assert.equal(a.beatGrid[0].offset, 100);
  assert.equal(a.beatGrid[1].bpm, 120);
  assert.equal(a.songStructure.mood, 'high');
  assert.equal(a.songStructure.bank, 'hot');
  assert.equal(a.songStructure.endBeat, 64);
  assert.deepEqual(a.songStructure.phrases.map((p) => p.type), ['Intro', 'Up', 'Chorus', 'Outro']);
  assert.equal(a.songStructure.phrases[1].fill, true);
  assert.equal(a.songStructure.phrases[1].fillBeat, 30);
  assert.equal(a.cues.length, 3);
  const cueB = a.cues.find((c) => c.pad === 1);
  assert.equal(cueB.letter, 'B');
  assert.equal(cueB.time, 8100);
  assert.equal(cueB.type, 'loop');
  assert.equal(cueB.loopTime, 9100);
  assert.equal(cueB.comment, 'Drop');
  assert.equal(cueB.color, '#ff9f1c');
  assert.equal(a.cues.find((c) => c.pad === null).type, 'cue');
  assert.equal(a.waveform.length, 64);
  assert.ok(a.waveform[1] > a.waveform[0]);
  assert.equal(beatToMs(a.beatGrid, 2), 600);
  assert.equal(beatToMs(a.beatGrid, 5), 2100);
});

test('real T7 analysis still parses (when mounted)', { skip: !fs.existsSync('/Volumes/T7/PIONEER/USBANLZ/P03D/0000BBF3/ANLZ0000.EXT') }, () => {
  const a = loadAnalysisFromBase('/Volumes/T7/PIONEER/USBANLZ/P03D/0000BBF3/ANLZ0000');
  assert.ok(a.beatGrid.length > 100);
  assert.ok(a.songStructure.phrases.length > 3);
  assert.ok(a.waveform.length > 1000);
  assert.ok(a.songStructure.phrases.some((p) => p.type === 'Chorus'));
});

test('parses PWV7 3-band detail waveform with 24-byte header', () => {
  const entries = [[0, 0, 0], [255, 128, 64], [10, 20, 30], [255, 255, 255]];
  const a = parseAnlz(makeAnlz([bandTag('PWV7', entries)]));
  assert.equal(a.bandsSource, 'PWV7');
  assert.equal(a.tags.PWV7.readUInt32BE(12), 3);
  assert.equal(a.tags.PWV7.readUInt32BE(16), 4);
  assert.equal(a.tags.PWV7.length, 24 + 4 * 3);
  assert.deepEqual(a.bands.low, [0, 1, 10 / 255, 1]);
  assert.ok(Math.abs(a.bands.mid[1] - 128 / 255) < 1e-12);
  assert.ok(Math.abs(a.bands.mid[2] - 20 / 255) < 1e-12);
  assert.ok(Math.abs(a.bands.high[1] - 64 / 255) < 1e-12);
  assert.ok(Math.abs(a.bands.high[2] - 30 / 255) < 1e-12);
  assert.equal(a.bands.high[3], 1);
  // Existing fields stay present/unchanged when only bands are supplied.
  assert.deepEqual(a.waveform, []);
  assert.equal(a.songStructure, null);
  assert.equal(a.bandsSource, 'PWV7');
});

test('parses PWV6 preview bands as fallback and prefers PWV7 when both exist', () => {
  const p6 = bandTag('PWV6', [[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
  const only6 = parseAnlz(makeAnlz([p6]));
  assert.equal(only6.bandsSource, 'PWV6');
  assert.equal(only6.tags.PWV6.readUInt32BE(4), 20);
  assert.equal(only6.bands.low.length, 3);
  assert.deepEqual(only6.bands.low, [1, 0, 0]);
  assert.deepEqual(only6.bands.mid, [0, 1, 0]);
  assert.deepEqual(only6.bands.high, [0, 0, 1]);

  const p7 = bandTag('PWV7', [[7, 8, 9]]);
  const both = parseAnlz(makeAnlz([p6, p7]));
  assert.equal(both.bandsSource, 'PWV7');
  assert.equal(both.bands.low.length, 1);
  assert.equal(both.bands.low[0], 7 / 255);
});

test('missing or empty waveform sections are tolerated', () => {
  const a = parseAnlz(makeAnlz([]));
  assert.equal(a.bands, null);
  assert.equal(a.bandsSource, null);
  assert.deepEqual(a.waveform, []);

  const empty7 = parseAnlz(makeAnlz([bandTag('PWV7', [])]));
  assert.equal(empty7.bands, null);
  assert.equal(empty7.bandsSource, null);
});

test('loadAnalysisFromBase reads optional 2EX and prefers PWV7 over EXT PWV6', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prolink-anlz-'));
  const base = path.join(dir, 'ANLZ0000');
  try {
    fs.writeFileSync(base + '.DAT', makeAnlz([]));
    fs.writeFileSync(base + '.EXT', makeAnlz([
      bandTag('PWV6', [[255, 0, 0], [0, 255, 0], [0, 0, 255]]),
    ]));

    // No .2EX: no throw, fall back to .EXT PWV6.
    const without2ex = loadAnalysisFromBase(base);
    assert.equal(without2ex.hasExt, true);
    assert.equal(without2ex.has2EX, false);
    assert.deepEqual(without2ex.bands.low, [1, 0, 0]);
    assert.deepEqual(without2ex.bands.mid, [0, 1, 0]);
    assert.deepEqual(without2ex.bands.high, [0, 0, 1]);

    fs.writeFileSync(base + '.2EX', makeAnlz([
      bandTag('PWV7', [[0, 255, 0], [0, 0, 255], [255, 255, 255]]),
    ]));
    const with2ex = loadAnalysisFromBase(base);
    assert.equal(with2ex.has2EX, true);
    assert.equal(with2ex.bands.low.length, 3);
    assert.deepEqual(with2ex.bands.low, [0, 0, 1]);
    assert.deepEqual(with2ex.bands.mid, [1, 0, 1]);
    assert.deepEqual(with2ex.bands.high, [0, 1, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeTrack resamples bands to a 900-point spectrum or null', () => {
  const bands = {
    low: [0, 1, 0],
    mid: [0, 0, 1],
    high: [1, 0, 0],
  };
  for (const analysis of [{ spectrum: bands }, { bands }]) {
    const track = normalizeTrack({ title: 'Spectrum' }, analysis);
    assert.ok(track.spectrum);
    assert.equal(track.spectrum.low.length, 900);
    assert.equal(track.spectrum.mid.length, 900);
    assert.equal(track.spectrum.high.length, 900);
    assert.equal(track.spectrum.low[450], 1);
    assert.equal(track.spectrum.mid[450], 0);
    assert.equal(track.spectrum.high[450], 0);
    assert.equal(track.spectrum.high[10], 1);
    for (const v of track.spectrum.low.concat(track.spectrum.mid, track.spectrum.high)) {
      assert.ok(v >= 0 && v <= 1);
    }
  }
  assert.equal(normalizeTrack({ title: 'No spectrum' }, {}).spectrum, null);
});

test('real T7 PWV7/PWV6 offsets and spectrum (when mounted)', { skip: !fs.existsSync('/Volumes/T7/PIONEER/USBANLZ/P03D/0000BBF3/ANLZ0000.2EX') }, () => {
  const base = '/Volumes/T7/PIONEER/USBANLZ/P03D/0000BBF3/ANLZ0000';
  const raw = fs.readFileSync(base + '.2EX');
  const p7 = findTag(raw, 'PWV7');
  assert.ok(p7);
  // Entries start at 24 (lenEntryBytes=3, lenEntries=51025) on the T7 export.
  assert.equal(p7.readUInt32BE(4), 24);
  assert.equal(p7.readUInt32BE(12), 3);
  const n7 = p7.readUInt32BE(16);
  assert.equal(n7, 51025);
  assert.equal(p7.length, 24 + n7 * 3);

  const parsed7 = parseAnlz(raw);
  assert.equal(parsed7.bandsSource, 'PWV7');
  assert.equal(parsed7.bands.low.length, n7);
  for (const idx of [8, 100, 1000, 50000]) {
    const o = 24 + idx * 3;
    assert.ok(Math.abs(parsed7.bands.low[idx] - p7[o] / 255) < 1e-12);
    assert.ok(Math.abs(parsed7.bands.mid[idx] - p7[o + 1] / 255) < 1e-12);
    assert.ok(Math.abs(parsed7.bands.high[idx] - p7[o + 2] / 255) < 1e-12);
  }

  // PWV6 in the same .2EX starts at 20 and has 1200 entries.
  const p6 = findTag(raw, 'PWV6');
  assert.ok(p6);
  assert.equal(p6.readUInt32BE(4), 20);
  assert.equal(p6.readUInt32BE(12), 3);
  assert.equal(p6.readUInt32BE(16), 1200);
  assert.equal(p6.length, 20 + 1200 * 3);
  const parsed6 = parseAnlz(makeAnlz([p6]));
  assert.equal(parsed6.bandsSource, 'PWV6');
  assert.equal(parsed6.bands.low.length, 1200);
  for (const idx of [0, 8, 600, 1199]) {
    const o = 20 + idx * 3;
    assert.ok(Math.abs(parsed6.bands.low[idx] - p6[o] / 255) < 1e-12);
    assert.ok(Math.abs(parsed6.bands.mid[idx] - p6[o + 1] / 255) < 1e-12);
    assert.ok(Math.abs(parsed6.bands.high[idx] - p6[o + 2] / 255) < 1e-12);
  }

  // Library path: .2EX PWV7 wins over .EXT (which has no PWV6 here).
  const loaded = loadAnalysisFromBase(base);
  assert.equal(loaded.has2EX, true);
  assert.equal(loaded.bands.low.length, n7);
  const track = normalizeTrack({ title: 'T7' }, loaded);
  assert.equal(track.spectrum.low.length, 900);
  assert.ok(track.spectrum.low.some((v) => v > 0));
  assert.ok(track.spectrum.mid.some((v) => v > 0));
  assert.ok(track.spectrum.high.some((v) => v > 0));
  assert.equal(track.spectrumRate, 50);
  assert.ok(track.spectrumHd);
  assert.equal(
    track.spectrumHd.low.length,
    Math.max(900, Math.min(20000, Math.round((track.durationMs / 1000) * 50))),
  );
  assert.equal(track.spectrumHd.low.length, track.spectrumHd.mid.length);
  assert.equal(track.spectrumHd.low.length, track.spectrumHd.high.length);
  assert.ok(track.spectrumHd.low.some((v) => v > 0));
  assert.ok(track.spectrumHd.mid.some((v) => v > 0));
  assert.ok(track.spectrumHd.high.some((v) => v > 0));

  // Live path uses the same selectBands logic after parsing EXT and 2EX.
  const ext = parseAnlz(fs.readFileSync(base + '.EXT'));
  const ext2 = parseAnlz(raw);
  assert.strictEqual(selectBands(ext2, ext), ext2.bands);
});

test('normalizeTrack exposes spectrumHd at 50 Hz, capped at 20000 samples', () => {
  const bands = {
    low: [0, 1, 0],
    mid: [0, 0, 1],
    high: [1, 0, 0],
  };
  // Both library-style (analysis.bands) and live-style (analysis.spectrum)
  // inputs must produce the same compatibility and HD fields.
  for (const analysis of [{ bands }, { spectrum: bands, source: 'prolink' }]) {
    const short = normalizeTrack({ title: 'Short', duration: 10 }, analysis);
    assert.equal(short.spectrum.low.length, 900);
    assert.equal(short.spectrumHd.low.length, 900);
    assert.equal(short.spectrumHd.mid.length, 900);
    assert.equal(short.spectrumHd.high.length, 900);

    const medium = normalizeTrack({ title: 'Medium', duration: 200 }, analysis);
    assert.equal(medium.spectrum.low.length, 900);
    assert.equal(medium.spectrumHd.low.length, 10000);
    assert.ok(medium.spectrumHd.low.some((v) => v > 0));

    const long = normalizeTrack({ title: 'Long', duration: 1000 }, analysis);
    assert.equal(long.spectrumHd.low.length, 20000);
    assert.equal(long.spectrumHd.mid.length, 20000);
    assert.equal(long.spectrumHd.high.length, 20000);
    assert.equal(long.spectrumRate, 50);

    for (const track of [short, medium, long]) {
      assert.equal(track.spectrumRate, 50);
      for (const band of ['low', 'mid', 'high']) {
        for (const value of track.spectrumHd[band]) {
          assert.ok(value >= 0 && value <= 1);
        }
      }
    }
  }
});

test('spectrumHd position sampling is monotonic at spectrumRate', () => {
  const duration = 60;
  const count = duration * 50;
  const ramp = Array.from({ length: count }, (_, i) => i / (count - 1));
  const track = normalizeTrack(
    { title: 'Ramp', duration },
    { bands: { low: ramp, mid: ramp, high: ramp } },
  );
  assert.equal(track.durationMs, 60000);
  assert.equal(track.spectrumHd.low.length, count);
  assert.equal(track.spectrumHd.low.length, track.spectrumHd.mid.length);
  assert.equal(track.spectrumHd.low.length, track.spectrumHd.high.length);

  // A consumer maps playhead time to a sample with floor(seconds * rate).
  let previous = -1;
  for (let tick = 0; tick <= duration * 10; tick++) {
    const seconds = tick / 10;
    const index = Math.min(track.spectrumHd.low.length - 1, Math.floor(seconds * track.spectrumRate));
    const value = track.spectrumHd.low[index];
    assert.ok(value >= previous, `band value went backwards at ${seconds}s`);
    previous = value;
  }
  for (const seconds of [0, 1, 5, 30, 59]) {
    const index = Math.min(track.spectrumHd.low.length - 1, Math.floor(seconds * track.spectrumRate));
    assert.equal(track.spectrumHd.low[index], +(index / (count - 1)).toFixed(3));
  }
});

test('spectrumHd is null when only legacy 900-point spectrum or no bands exist', () => {
  const legacySpectrum = {
    low: new Array(900).fill(0.5),
    mid: new Array(900).fill(0.4),
    high: new Array(900).fill(0.3),
  };
  const legacy = normalizeTrack({ title: 'Legacy', duration: 100, spectrum: legacySpectrum }, {});
  assert.equal(legacy.spectrum.low.length, 900);
  assert.equal(legacy.spectrum.low[450], 0.5);
  assert.equal(legacy.spectrumHd, null);
  assert.equal(legacy.spectrumRate, 50);

  const none = normalizeTrack({ title: 'None', duration: 100 }, {});
  assert.equal(none.spectrum, null);
  assert.equal(none.spectrumHd, null);
});
