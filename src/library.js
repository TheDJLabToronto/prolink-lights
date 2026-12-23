'use strict';

const fs = require('fs');
const path = require('path');
const { OneLibraryAdapter } = require('alphatheta-connect');
const { loadAnalysisFromBase, PAD_COLORS } = require('./anlz');

function findLibraryVolumes() {
  const volumes = [];
  const seen = new Set();
  const safelist = (dir) => {
    try { return fs.readdirSync(dir); } catch { return []; }
  };
  const scanRoot = (root, name) => {
    if (!root || seen.has(root)) return;
    for (const prefix of ['PIONEER', '.PIONEER']) {
      const db = path.join(root, prefix, 'rekordbox', 'exportLibrary.db');
      const pdb = path.join(root, prefix, 'rekordbox', 'export.pdb');
      if (fs.existsSync(db)) {
        seen.add(root);
        volumes.push({ name, root, db, pdb: fs.existsSync(pdb) ? pdb : null, oneLibrary: true });
        return;
      } else if (fs.existsSync(pdb)) {
        seen.add(root);
        volumes.push({ name, root, db: null, pdb, oneLibrary: false });
        return;
      }
    }
  };

  if (process.platform === 'darwin') {
    for (const name of safelist('/Volumes')) {
      if (name !== 'Macintosh HD') scanRoot(path.join('/Volumes', name), name);
    }
    return volumes;
  }

  // Linux / Raspberry Pi: removable media typically appears as
  // /media/<user>/<label> or /run/media/<user>/<label>; some systems use /mnt.
  for (const base of ['/media', '/run/media', '/mnt']) {
    for (const entry of safelist(base)) {
      const first = path.join(base, entry);
      scanRoot(first, entry);
      // /media and /run/media usually have a per-user directory first.
      for (const child of safelist(first)) scanRoot(path.join(first, child), child);
    }
  }
  return volumes;
}

function resample(values, count) {
  if (!values || !values.length) return [];
  if (values.length === count) return values.map((v) => +Number(v).toFixed(3));
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const a = Math.floor((i / count) * values.length);
    const b = Math.max(a + 1, Math.floor(((i + 1) / count) * values.length));
    let max = 0;
    for (let j = a; j < b && j < values.length; j++) {
      const v = Number(values[j]);
      if (v > max) max = v;
    }
    out[i] = +Math.max(0, Math.min(1, max)).toFixed(3);
  }
  return out;
}

function normalizeGrid(grid) {
  if (!Array.isArray(grid)) return [];
  return grid
    .map((b) => ({
      offset: Number(b.offset ?? b.time ?? 0),
      bpm: Number(b.bpm ?? (b.tempo ? b.tempo / 100 : 0)),
      count: Number(b.count ?? b.beat ?? 1),
    }))
    .filter((b) => Number.isFinite(b.offset) && b.bpm > 0)
    .sort((a, b) => a.offset - b.offset);
}

function normalizeCues(cues) {
  if (!Array.isArray(cues)) return [];
  return cues
    .filter((c) => c && Number.isFinite(Number(c.time)))
    .map((c) => {
      const pad = c.pad ?? (c.hotCue >= 1 ? c.hotCue - 1 : null);
      const letter = pad !== null && pad < 8 ? String.fromCharCode(65 + pad) : null;
      const color = c.color || c.colorRgb && (c.colorRgb.r || c.colorRgb.g || c.colorRgb.b)
        ? (c.color || '#' + ['r', 'g', 'b'].map((k) => Number(c.colorRgb[k] || 0).toString(16).padStart(2, '0')).join(''))
        : (pad !== null ? PAD_COLORS[pad % PAD_COLORS.length] : '#ffffff');
      return {
        hotCue: c.hotCue ?? (pad !== null ? pad + 1 : 0),
        pad: pad !== null && pad < 8 ? pad : null,
        letter,
        type: c.type === 2 || c.type === 'loop' ? 'loop' : 'cue',
        time: Number(c.time),
        loopTime: c.loopTime && Number(c.loopTime) > 0 ? Number(c.loopTime) : null,
        loopNumerator: c.loopNumerator && Number(c.loopNumerator) > 0 ? Number(c.loopNumerator) : null,
        loopDenominator: c.loopDenominator && Number(c.loopDenominator) > 0 ? Number(c.loopDenominator) : null,
        color,
        colorCode: c.colorCode ?? 0,
        comment: c.comment || '',
        name: c.comment || (letter ? `Hot Cue ${letter}` : 'Memory'),
      };
    })
    .sort((a, b) => a.time - b.time);
}

function normalizeStructure(s) {
  if (!s) return null;
  const phrases = Array.isArray(s.phrases)
    ? s.phrases.map((p) => ({
      index: p.index,
      beat: Number(p.beat),
      kind: p.kind,
      type: p.type || p.phraseType || 'Unknown',
      fill: !!p.fill,
      fillBeat: p.fillBeat ?? null,
    })).filter((p) => Number.isFinite(p.beat))
    : [];
  return {
    mood: s.mood || 'high',
    bank: s.bank || 'default',
    endBeat: s.endBeat ?? s.end_beat ?? null,
    phrases,
  };
}

function isBandSource(source) {
  return !!source
    && Array.isArray(source.low) && !!source.low.length
    && Array.isArray(source.mid) && !!source.mid.length
    && Array.isArray(source.high) && !!source.high.length;
}

function pickBandSource(...sources) {
  for (const source of sources) {
    if (isBandSource(source)) return source;
  }
  return null;
}

function normalizeSpectrum(source, count = 900) {
  if (!isBandSource(source)) return null;
  return {
    low: resample(source.low, count),
    mid: resample(source.mid, count),
    high: resample(source.high, count),
  };
}

function normalizeTrack(base, analysis = {}) {
  const beatGrid = normalizeGrid(analysis.beatGrid || base.beatGrid);
  const cues = normalizeCues(analysis.cues || base.cues || base.cueAndLoops);
  const structure = normalizeStructure(analysis.songStructure || base.songStructure);
  let waveform = [];
  if (Array.isArray(analysis.waveform) && analysis.waveform.length) {
    waveform = analysis.waveform;
  } else if (Array.isArray(base.waveform)) {
    waveform = base.waveform;
  } else if (Array.isArray(base.waveformHd) && base.waveformHd.length) {
    waveform = base.waveformHd.map((w) => Math.max(0, Math.min(1, (w.height || 0) / 31)));
  }
  const durationMs = Math.round(Number(base.duration || 0) * 1000)
    || (beatGrid.length ? beatGrid[beatGrid.length - 1].offset + 60000 / beatGrid[beatGrid.length - 1].bpm : 0);
  // Raw PWV7/PWV6 bands are available under analysis.spectrum/analysis.bands
  // (live and library both pass them) or base.bands. base.spectrum is an
  // already-normalized 900-point array, so it remains a legacy fallback for
  // `spectrum` but cannot supply high-resolution detail.
  const fullBands = pickBandSource(analysis.spectrum, analysis.bands, base.bands);
  const spectrumSource = pickBandSource(analysis.spectrum, analysis.bands, base.spectrum, base.bands);
  const durationSec = Math.max(0, Number(durationMs) / 1000 || 0);
  const hdCount = Math.max(900, Math.min(20000, Math.round(durationSec * 50)));
  return {
    id: base.id,
    title: base.title || 'Untitled',
    artist: base.artist?.name || base.artist || '',
    album: base.album?.name || base.album || '',
    key: base.key?.name || base.key || '',
    genre: base.genre?.name || base.genre || '',
    durationMs,
    bpm: Number(base.tempo || base.bpm || (beatGrid[0]?.bpm ?? 0)) || 0,
    analyzePath: base.analyzePath || null,
    beatGrid,
    cues,
    structure,
    waveform: resample(waveform, 900),
    spectrum: normalizeSpectrum(spectrumSource, 900),
    spectrumHd: fullBands ? normalizeSpectrum(fullBands, hdCount) : null,
    spectrumRate: 50,
    source: analysis.source || 'library',
  };
}

class LocalLibrary {
  constructor(settings = {}) {
    this.settings = settings;
    this.adapter = null;
    this.volume = null;
    this.rows = new Map();
    this.error = null;
    this.volumes = [];
  }

  scan() {
    return findLibraryVolumes();
  }

  open(volumePath) {
    const vol = volumePath || (findLibraryVolumes()[0]?.root);
    if (!vol) throw new Error('No Rekordbox USB library found. Mount the USB stick or choose its folder.');
    const dbPath = path.join(vol, 'PIONEER', 'rekordbox', 'exportLibrary.db');
    const altPath = path.join(vol, '.PIONEER', 'rekordbox', 'exportLibrary.db');
    const db = fs.existsSync(dbPath) ? dbPath : altPath;
    if (!fs.existsSync(db)) {
      throw new Error('This volume has no OneLibrary exportLibrary.db. Re-export it from rekordbox 7, or use LIVE mode with the CDJs connected.');
    }
    if (this.adapter) {
      try { this.adapter.close(); } catch { /* ignore */ }
    }
    this.error = null;
    this.adapter = new OneLibraryAdapter(db);
    this.volume = { root: vol, db, name: path.basename(vol) };
    this.volumes = findLibraryVolumes();
    this.rows.clear();
    for (const t of this.adapter.findAllTracks()) this.rows.set(t.id, t);
    return this.volume;
  }

  isOpen() { return !!this.adapter; }

  list(query = '') {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    for (const t of this.rows.values()) {
      const artist = t.artist?.name || '';
      if (q && !(t.title || '').toLowerCase().includes(q) && !artist.toLowerCase().includes(q)) continue;
      out.push({
        id: t.id,
        title: t.title || 'Untitled',
        artist,
        bpm: Number(t.tempo || 0),
        duration: Number(t.duration || 0),
        hasAnalysis: !!t.analyzePath,
      });
    }
    out.sort((a, b) => (a.artist + a.title).localeCompare(b.artist + b.title));
    return out;
  }

  loadTrack(id, options = {}) {
    if (!this.adapter) throw new Error('Library is not open');
    const t = this.rows.get(Number(id));
    if (!t) throw new Error(`Track ${id} is not in this library`);
    if (!t.analyzePath) throw new Error('This track has no analysis on the USB stick');
    if (this.volume?.root && !fs.existsSync(path.join(this.volume.root, t.analyzePath + '.DAT'))) {
      // analysis path in the database is volume-relative with a leading slash
      throw new Error('The analysis file is missing from the USB stick');
    }
    const base = path.join(this.volume.root, t.analyzePath);
    const analysis = loadAnalysisFromBase(base, { source: 'usb' });
    return normalizeTrack({
      ...t,
      beatGrid: analysis.beatGrid,
      cues: analysis.cues,
      songStructure: analysis.songStructure,
      waveform: analysis.waveform,
      spectrum: analysis.bands,
      analyzePath: t.analyzePath,
    }, analysis);
  }
}

module.exports = {
  findLibraryVolumes, LocalLibrary, normalizeTrack, normalizeGrid, normalizeCues,
  normalizeStructure, resample,
};
