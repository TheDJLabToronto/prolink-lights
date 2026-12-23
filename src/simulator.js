'use strict';

const { EventEmitter } = require('events');
const { beatAt } = require('./util');
const { beatToMs, PAD_COLORS } = require('./anlz');

class Simulator extends EventEmitter {
  constructor({ engine, library } = {}) {
    super();
    this.engine = engine;
    this.library = library;
    this.deckId = 100;
    this.track = null;
    this.playing = false;
    this.positionMs = 0;
    this.rate = 1;
    this.loop = { active: false, startMs: 0, endMs: 0 };
    this.spin = null;
    this.timer = null;
    this.lastTickAt = 0;
    this.lastStatusAt = 0;
    this.lastBeat = null;
    this.trackStartedAt = 0;
  }

  async loadTrack(id) {
    if (!this.library?.isOpen()) throw new Error('Open a Rekordbox USB library first.');
    const track = await this.library.loadTrack(id);
    if (!track.cues.some((c) => c.pad !== null && c.pad !== undefined)) {
      // A rehearsal convenience: many USB exports have phrases but no hot
      // cues.  These pads exist only in the simulator and are clearly marked;
      // they are never sent to the CDJs or used in LIVE mode.
      const seen = [];
      const makePad = (type, pick = 0) => {
        const matches = (track.structure?.phrases || []).filter((p) => p.type === type);
        const p = matches[pick];
        if (!p) return;
        const time = beatToMs(track.beatGrid, p.beat);
        if (time === null || time < 0 || time >= track.durationMs - 500) return;
        if (seen.some((t) => Math.abs(t - time) < 800)) return;
        seen.push(time);
        const pad = track.cues.length;
        if (pad >= 8) return;
        track.cues.push({
          hotCue: pad + 1, pad, letter: String.fromCharCode(65 + pad), type: 'cue',
          time, loopTime: null, color: PAD_COLORS[pad % PAD_COLORS.length],
          colorCode: 0, comment: `Demo ${type}`, name: `Demo ${type}`, demo: true,
        });
      };
      // Intro, ups, choruses, downs, bridge then outro make an expressive set.
      makePad('Intro'); makePad('Up'); makePad('Chorus'); makePad('Down');
      makePad('Chorus', 1); makePad('Up', 1); makePad('Bridge'); makePad('Outro');
      track.cues.sort((a, b) => a.time - b.time);
      track.cues.forEach((c, i) => { c.pad = i; c.hotCue = i + 1; c.letter = String.fromCharCode(65 + i); c.color = PAD_COLORS[i % PAD_COLORS.length]; });
      track.demoCues = true;
    }
    this.track = track;
    this.positionMs = 0;
    this.playing = false;
    this.rate = 1;
    this.loop = { active: false, startMs: 0, endMs: 0 };
    this.spin = null;
    this.trackStartedAt = Date.now();
    this.engine.setMode('sim');
    this.engine.setTrack(this.deckId, track, Date.now());
    this.engine.ingestStatus(this.deckId, this.statusSnapshot(5), Date.now());
    this.emit('track', track);
    this.emit('state', this.info());
    return track;
  }

  start() {
    if (this.timer) return;
    this.lastTickAt = Date.now();
    this.lastStatusAt = 0;
    this.timer = setInterval(() => this.tick(), 33);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    this.spin = null;
    this.rate = 1;
  }

  statusSnapshot(playState = null) {
    const t = this.track;
    const bpm = t?.bpm || 0;
    let beat = null;
    let beatInMeasure = 0;
    if (t?.beatGrid?.length) {
      const b = beatAt(t.beatGrid, this.positionMs);
      if (b && b.index >= 0) {
        beat = b.index + 1;
        beatInMeasure = b.entry.count;
      }
    }
    const state = playState ?? (this.playing ? (this.loop.active ? 4 : 3) : 5);
    return {
      playState: state,
      trackId: t?.id || 0,
      trackBPM: bpm,
      effectivePitch: this.playing || state === 3 || state === 4 ? 1 : 0,
      effectiveBpm: bpm,
      isOnAir: this.playing,
      isMaster: true,
      isSync: false,
      beat,
      beatInMeasure,
      beatsUntilCue: null,
      trackDeviceId: 1,
      trackSlot: 3,
      trackType: 1,
    };
  }

  tick() {
    const now = Date.now();
    const dt = Math.min(0.15, (now - this.lastTickAt) / 1000);
    this.lastTickAt = now;
    if (!this.track) return;
    if (this.playing) {
      this.positionMs += dt * 1000 * this.rate;
      if (this.loop.active && this.positionMs >= this.loop.endMs && this.rate > 0) {
        const len = Math.max(1, this.loop.endMs - this.loop.startMs);
        this.positionMs = this.loop.startMs + ((this.positionMs - this.loop.startMs) % len);
      }
      if (this.positionMs >= this.track.durationMs) {
        this.positionMs = this.track.durationMs;
        this.playing = false;
        this.rate = 1;
        this.emit('state', this.info());
      }
      if (this.positionMs < 0) {
        this.positionMs = 0;
        this.rate = 1;
      }
    }
    // Position packets are sent every ~30 ms, just like a CDJ-3000.
    this.engine.ingestPosition(this.deckId, {
      playhead: Math.max(0, this.positionMs),
      bpm: this.track.bpm,
      pitch: this.rate,
    }, now);
    // Status packets go at 5 Hz.
    if (now - this.lastStatusAt >= 195) {
      this.lastStatusAt = now;
      const b = this.track.beatGrid?.length ? beatAt(this.track.beatGrid, this.positionMs) : null;
      const beat = b && b.index >= 0 ? b.index + 1 : null;
      const beatInMeasure = b && b.index >= 0 ? b.entry.count : 0;
      if (beat !== this.lastBeat) this.lastBeat = beat;
      const playState = this.spin ? 8 : (this.playing ? (this.loop.active ? 4 : 3) : 5);
      this.engine.ingestStatus(this.deckId, {
        ...this.statusSnapshot(playState),
        beat, beatInMeasure,
      }, now);
    }
    if (this.spin && now >= this.spin.until) {
      this.spin = null;
      this.rate = 1;
      this.emit('state', this.info());
    }
  }

  play() {
    if (!this.track) throw new Error('Load a track in the simulator first.');
    if (this.positionMs >= this.track.durationMs - 100) this.positionMs = 0;
    this.playing = true;
    this.rate = 1;
    this.start();
    this.emit('state', this.info());
  }

  pause() {
    this.playing = false;
    this.rate = 1;
    this.spin = null;
    this.emit('state', this.info());
  }

  seek(positionMs) {
    if (!this.track) return;
    this.positionMs = Math.max(0, Math.min(this.track.durationMs, Number(positionMs)));
    this.emit('state', this.info());
  }

  cue(index) {
    if (!this.track) throw new Error('Load a track in the simulator first.');
    const cues = this.track.cues.filter((c) => c.pad !== null);
    const cue = cues.find((c) => c.pad === Number(index));
    if (!cue) throw new Error('That hot cue is not assigned in this track.');
    this.positionMs = cue.time;
    this.playing = true;
    this.rate = 1;
    this.spin = null;
    this.start();
    this.engine.ingestPosition(this.deckId, { playhead: this.positionMs, bpm: this.track.bpm, pitch: 1 }, Date.now());
    this.emit('state', this.info());
  }

  jumpToDrop() {
    if (!this.track) throw new Error('Load a track in the simulator first.');
    const phrases = this.track.structure?.phrases || [];
    const chorus = phrases.find((p) => p.type === 'Chorus') || phrases[Math.min(phrases.length - 1, 4)];
    if (!chorus) throw new Error('No phrase analysis on this track.');
    const t = beatToMs(this.track.beatGrid, chorus.beat);
    if (t === null) throw new Error('No beat grid for this phrase.');
    this.positionMs = Math.max(0, t);
    this.playing = true;
    this.rate = 1;
    this.spin = null;
    this.start();
    this.engine.ingestPosition(this.deckId, { playhead: this.positionMs, bpm: this.track.bpm, pitch: 1 }, Date.now());
    this.emit('state', this.info());
  }

  spinBack(durationMs = 520) {
    if (!this.track) throw new Error('Load a track in the simulator first.');
    if (!this.playing) this.play();
    if (this.spin) return;
    this.spin = { until: Date.now() + durationMs };
    this.rate = -1.65;
    this.emit('state', this.info());
  }

  toggleLoop(beats = 16) {
    if (!this.track) throw new Error('Load a track in the simulator first.');
    if (this.loop.active) {
      this.loop = { active: false, startMs: 0, endMs: 0 };
    } else {
      const grid = this.track.beatGrid || [];
      if (!grid.length) throw new Error('No beat grid to loop against.');
      const b = beatAt(grid, this.positionMs);
      const startIdx = Math.max(0, b?.index ?? 0);
      const startMs = grid[startIdx]?.offset ?? 0;
      const endMs = beatToMs(grid, startIdx + 1 + beats) ?? this.track.durationMs;
      this.loop = { active: true, startMs, endMs };
    }
    this.engine.ingestStatus(this.deckId, this.statusSnapshot(), Date.now());
    this.emit('state', this.info());
  }

  info() {
    return {
      loaded: !!this.track,
      track: this.track ? {
        id: this.track.id, title: this.track.title, artist: this.track.artist,
        bpm: this.track.bpm, durationMs: this.track.durationMs, demoCues: !!this.track.demoCues,
      } : null,
      playing: this.playing,
      positionMs: Math.round(this.positionMs),
      loop: this.loop,
      spinning: !!this.spin,
    };
  }
}

module.exports = { Simulator };
