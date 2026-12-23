'use strict';

// Small, dependency-free ANLZ parser for the parts a light show needs:
// beat grid, hot/memory cues, phrase (song structure) analysis and path.
// The binary layouts follow the community documentation (Deep Symmetry) and
// pyrekordbox's structs.  We intentionally keep this parser independent of the
// Pro DJ Link networking library so it can be used for offline previews and to
// work around a phrase-parser bug in that library.

const fs = require('fs');

const XOR_MASK = Buffer.from('cbe1eefae5eeadeee9d2e9ebe1e9f3e8e9f4e1', 'hex');

const MOODS = { 1: 'high', 2: 'mid', 3: 'low' };
const BANKS = {
  0: 'default', 1: 'cool', 2: 'natural', 3: 'hot', 4: 'subtle',
  5: 'warm', 6: 'vivid', 7: 'club_1', 8: 'club_2',
};
const PHRASES = {
  high: { 1: 'Intro', 2: 'Up', 3: 'Down', 5: 'Chorus', 6: 'Outro' },
  mid: {
    1: 'Intro', 2: 'Verse 1', 3: 'Verse 2', 4: 'Verse 3', 5: 'Verse 4',
    6: 'Verse 5', 7: 'Verse 6', 8: 'Bridge', 9: 'Chorus', 10: 'Outro',
  },
  low: {
    1: 'Intro', 2: 'Verse 1', 3: 'Verse 1', 4: 'Verse 1', 5: 'Verse 2',
    6: 'Verse 2', 7: 'Verse 2', 8: 'Bridge', 9: 'Chorus', 10: 'Outro',
  },
};

// Rekordbox's hot-cue palette, used when a PCO2 record has no explicit RGB.
// These are deliberately vivid and correspond to pads A-H.
const PAD_COLORS = [
  '#37f58c', '#ff9f1c', '#ff3b5c', '#ff5df2',
  '#9d6bff', '#3da5ff', '#ffe14a', '#31e7ff',
];

function u8(b, o) { return b[o] ?? 0; }
function u16(b, o) { return b.length >= o + 2 ? b.readUInt16BE(o) : 0; }
function u32(b, o) { return b.length >= o + 4 ? b.readUInt32BE(o) : 0; }
function i32(b, o) { return b.length >= o + 4 ? b.readInt32BE(o) : 0; }
function i16(b, o) { return b.length >= o + 2 ? b.readInt16BE(o) : 0; }

function decodeUtf16be(buf) {
  const units = [];
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const u = (buf[i] << 8) | buf[i + 1];
    if (u === 0) break;
    units.push(u);
  }
  return String.fromCharCode(...units);
}

function hex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
}

function parseBeatGrid(tag) {
  // PQTZ content starts after the 12-byte tag header.
  if (tag.length < 24) return [];
  const count = u32(tag, 20);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const o = 24 + i * 8;
    if (o + 8 > tag.length) break;
    const beat = u16(tag, o);
    const tempo = u16(tag, o + 2);
    const time = u32(tag, o + 4);
    if (tempo === 0 || tempo === 0xffff) continue;
    entries.push({ offset: time, bpm: tempo / 100, count: beat || 1 });
  }
  entries.sort((a, b) => a.offset - b.offset);
  return entries;
}

function parsePcoB(tag) {
  const out = [];
  if (tag.length < 20) return out;
  const count = u16(tag, 18);
  let p = 24;
  for (let i = 0; i < count && p + 24 <= tag.length; i++) {
    const entryLen = u32(tag, p + 8) || 52;
    const hotCue = u32(tag, p + 12);
    const type = u8(tag, p + 28); // 1 cue, 2 loop
    const time = u32(tag, p + 32);
    const loopTime = i32(tag, p + 36);
    out.push({
      hotCue,
      pad: hotCue >= 1 ? hotCue - 1 : null,
      letter: hotCue >= 1 ? String.fromCharCode(64 + Math.min(hotCue, 8)) : null,
      type: type === 2 ? 'loop' : 'cue',
      time,
      loopTime: type === 2 && loopTime > 0 ? loopTime : null,
      colorCode: 0,
      color: null,
      comment: '',
      colorId: 0,
    });
    if (entryLen < 24) break;
    p += entryLen;
  }
  return out;
}

function parsePco2(tag) {
  const out = [];
  if (tag.length < 20) return out;
  const count = u16(tag, 16);
  let p = 20;
  for (let i = 0; i < count && p + 48 <= tag.length; i++) {
    if (tag.subarray(p, p + 4).toString('ascii') !== 'PCP2') break;
    const entryLen = u32(tag, p + 8) || 48;
    const hotCue = u32(tag, p + 12);
    const type = u8(tag, p + 16);
    const time = u32(tag, p + 20);
    const loopTime = i32(tag, p + 24);
    const colorId = u8(tag, p + 28);
    const commentBytes = u32(tag, p + 40);
    const commentEnd = Math.min(p + 44 + commentBytes, p + entryLen);
    const comment = commentBytes > 0 ? decodeUtf16be(tag.subarray(p + 44, commentEnd)).replace(/\0+$/, '') : '';
    const tail = p + 44 + commentBytes;
    const colorCode = u8(tag, tail);
    const r = u8(tag, tail + 1);
    const g = u8(tag, tail + 2);
    const b = u8(tag, tail + 3);
    const pad = hotCue >= 1 ? hotCue - 1 : null;
    const explicit = r || g || b;
    out.push({
      hotCue,
      pad,
      letter: pad !== null && pad < 8 ? String.fromCharCode(65 + pad) : null,
      type: type === 2 ? 'loop' : 'cue',
      time,
      loopTime: type === 2 && loopTime > 0 ? loopTime : null,
      colorId,
      colorCode,
      color: explicit ? hex(r, g, b) : null,
      comment,
      loopNumerator: u16(tag, p + 36) || 0,
      loopDenominator: u16(tag, p + 38) || 1,
    });
    if (entryLen < 48) break;
    p += entryLen;
  }
  return out;
}

function parsePssi(rawTag) {
  if (rawTag.length < 32) return null;
  let tag = rawTag;
  // The PSSI body in a rekordbox export is XOR-masked.  Detect this from the
  // mood field (valid: 1..3) and unmask exactly as rekordbox does.
  const moodRaw = u16(tag, 18);
  if (moodRaw < 1 || moodRaw > 3) {
    const lenEntries = u16(tag, 16);
    tag = Buffer.from(tag);
    for (let x = 0; x < tag.length - 18; x++) {
      const mask = (XOR_MASK[x % XOR_MASK.length] + lenEntries) & 0xff;
      tag[18 + x] ^= mask;
    }
  }
  const lenEntries = u16(tag, 16);
  const mood = MOODS[u16(tag, 18)] || 'high';
  const endBeat = u16(tag, 26);
  const bank = BANKS[u8(tag, 30)] || 'default';
  const map = PHRASES[mood];
  const phrases = [];
  const entryLen = u32(tag, 12) || 24;
  let p = 32;
  for (let i = 0; i < lenEntries && p + 24 <= tag.length; i++) {
    const index = u16(tag, p);
    const beat = u16(tag, p + 2);
    const kind = u16(tag, p + 4);
    const fill = u8(tag, p + 21);
    const fillBeat = u16(tag, p + 22);
    phrases.push({
      index: index || i + 1,
      beat,
      kind,
      type: map[kind] || 'Unknown',
      fill: fill > 0,
      fillBeat: fill > 0 ? fillBeat : null,
    });
    p += entryLen;
  }
  return { mood, bank, endBeat, phrases };
}

function parsePwv5(tag) {
  if (tag.length < 24) return null;
  const lenEntries = u32(tag, 16);
  if (!lenEntries) return null;
  const data = tag.subarray(24);
  const out = new Array(Math.min(lenEntries, Math.floor(data.length / 2)));
  for (let i = 0; i < out.length; i++) {
    const word = data.readUInt16BE(i * 2);
    out[i] = ((word & 0x7c) >> 2) / 31;
  }
  return out;
}

// PWV7 (.2EX detail) and PWV6 (.2EX preview) both store one byte each for the
// low/mid/high bands.  PWV7 entries begin after a 24-byte header and PWV6
// entries after a 20-byte header (both include the common 12-byte tag header).
function parseBandTag(tag, expectedHeader) {
  if (tag.length < expectedHeader) return null;
  const lenEntry = u32(tag, 12);
  const lenEntries = u32(tag, 16);
  if (lenEntry !== 3 || !lenEntries) return null;
  // Trust the tag's own header length when it is usable, otherwise fall back to
  // the layout for this tag type.
  const declaredHeader = u32(tag, 4);
  const headerLen = declaredHeader >= 12 && declaredHeader <= tag.length
    ? declaredHeader
    : expectedHeader;
  const available = Math.floor((tag.length - headerLen) / 3);
  const count = Math.min(lenEntries, available);
  if (count <= 0) return null;
  const low = new Array(count);
  const mid = new Array(count);
  const high = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = headerLen + i * 3;
    low[i] = tag[o] / 255;
    mid[i] = tag[o + 1] / 255;
    high[i] = tag[o + 2] / 255;
  }
  return { low, mid, high };
}

function parsePwv4(tag) {
  if (tag.length < 24) return null;
  const lenEntry = u32(tag, 12);
  const lenEntries = u32(tag, 16);
  if (lenEntry !== 6 || !lenEntries) return null;
  const start = 24;
  const data = tag.subarray(start, Math.min(tag.length, start + lenEntry * lenEntries));
  // 1200 columns, each with three big-endian u16 bands. Normalize to 0..1.
  const out = [];
  for (let i = 0; i + 6 <= data.length; i += 6) {
    const low = u16(data, i);
    const mid = u16(data, i + 2);
    const high = u16(data, i + 4);
    out.push(Math.min(1, Math.sqrt(low * low + mid * mid + high * high) / 900));
  }
  return out;
}

function parseTagHeader(buf, i) {
  return {
    type: buf.subarray(i, i + 4).toString('ascii'),
    lenHeader: u32(buf, i + 4),
    lenTag: u32(buf, i + 8),
  };
}

function parseAnlz(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return { tags: {}, cues: [], beatGrid: [], songStructure: null, waveform: [], bands: null, bandsSource: null };
  if (buf.subarray(0, 4).toString('ascii') !== 'PMAI') throw new Error('Not an ANLZ file');
  const lenHeader = u32(buf, 4);
  const lenFile = Math.min(u32(buf, 8) || buf.length, buf.length);
  const tags = {};
  let i = lenHeader;
  while (i + 12 <= lenFile) {
    const h = parseTagHeader(buf, i);
    if (!h.lenTag || h.lenTag < 12) break;
    const tag = buf.subarray(i, Math.min(i + h.lenTag, lenFile));
    tags[h.type] = tag;
    i += h.lenTag;
  }
  // 3-band color waveform: PWV7 detail is preferred, PWV6 preview is the
  // fallback when PWV7 is absent or malformed.
  let bands = null;
  let bandsSource = null;
  if (tags.PWV7) {
    const parsed = parseBandTag(tags.PWV7, 24);
    if (parsed) { bands = parsed; bandsSource = 'PWV7'; }
  }
  if (!bands && tags.PWV6) {
    const parsed = parseBandTag(tags.PWV6, 20);
    if (parsed) { bands = parsed; bandsSource = 'PWV6'; }
  }
  const out = {
    tags,
    beatGrid: tags.PQTZ ? parseBeatGrid(tags.PQTZ) : [],
    cues: [],
    songStructure: tags.PSSI ? parsePssi(tags.PSSI) : null,
    waveform: tags.PWV5 ? parsePwv5(tags.PWV5) : (tags.PWV4 ? parsePwv4(tags.PWV4) : []),
    bands,
    bandsSource,
  };
  // PCO2 is the extended cue list (pads A-H, RGB and comments), and is what
  // modern CDJs use.  Only fall back to the legacy list when it is absent.
  if (tags.PCO2) {
    const ext = parsePco2(tags.PCO2);
    // The PCO2 "type" at the list level is 1 for hotcues and 0 for memory
    // points.  Keep only hot cues for pads, but also keep memory points so
    // callers can decide; memory points have pad === null.
    out.cues = ext.length ? ext : (tags.PCOB ? parsePcoB(tags.PCOB) : []);
  } else if (tags.PCOB) {
    out.cues = parsePcoB(tags.PCOB);
  }
  return out;
}

function readAnlzFile(path) {
  return parseAnlz(fs.readFileSync(path));
}

// Prefer the high-resolution PWV7 from .2EX; if that is unavailable, fall
// back to the PWV6 preview from .EXT (then any remaining parsed bands).
function selectBands(ext2, ext) {
  if (ext2?.bandsSource === 'PWV7') return ext2.bands;
  if (ext?.bandsSource === 'PWV6') return ext.bands;
  return ext2?.bands || ext?.bands || null;
}

// Complete analysis for a track by its extensionless ANLZ base path.
function loadAnalysisFromBase(basePath, options = {}) {
  const read = (ext) => {
    const p = basePath + ext;
    try { return fs.readFileSync(p); } catch { return null; }
  };
  const datBuf = read('.DAT');
  const extBuf = read('.EXT');
  const ext2Buf = read('.2EX');
  const empty = { tags: {}, beatGrid: [], cues: [], songStructure: null, waveform: [], bands: null, bandsSource: null };
  const dat = datBuf ? parseAnlz(datBuf) : empty;
  const ext = extBuf ? parseAnlz(extBuf) : empty;
  const ext2 = ext2Buf ? parseAnlz(ext2Buf) : empty;
  const cues = ext.cues.length ? ext.cues : dat.cues;
  const cuesWithColors = cues.map((c) => ({
    ...c,
    color: c.color || (c.pad !== null ? PAD_COLORS[c.pad % PAD_COLORS.length] : '#ffffff'),
    name: c.comment || (c.pad !== null ? `Hot Cue ${c.letter}` : 'Memory'),
  }));
  const beatGrid = (ext.beatGrid.length && ext.beatGrid[0].offset < 100000) ? ext.beatGrid : dat.beatGrid;
  const songStructure = ext.songStructure || dat.songStructure;
  return {
    beatGrid,
    cues: cuesWithColors,
    songStructure,
    waveform: dat.waveform.length ? dat.waveform : ext.waveform,
    bands: selectBands(ext2, ext),
    path: dat.tags.PPTH ? null : null,
    hasExt: !!extBuf,
    has2EX: !!ext2Buf,
    ...options,
  };
}

function beatToMs(beatGrid, beatNumber) {
  // Prefer the exact analyzed beat (entries are consecutive beats).
  const idx = Math.round(beatNumber) - 1;
  if (idx >= 0 && idx < beatGrid.length) return beatGrid[idx].offset;
  if (!beatGrid.length) return null;
  const first = beatGrid[0];
  const last = beatGrid[beatGrid.length - 1];
  if (beatNumber < 1) {
    const interval = 60000 / first.bpm;
    return Math.max(0, first.offset + (beatNumber - 1) * interval);
  }
  const interval = 60000 / last.bpm;
  return last.offset + (beatNumber - beatGrid.length) * interval;
}

module.exports = {
  PAD_COLORS, MOODS, BANKS, PHRASES,
  parseAnlz, loadAnalysisFromBase, selectBands, beatToMs, readAnlzFile, u16, u32,
};
