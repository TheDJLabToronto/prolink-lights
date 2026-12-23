'use strict';

const os = require('os');
const { EventEmitter } = require('events');
const { bringOnline, fetchFile, MediaSlot, TrackType, DeviceType } = require('alphatheta-connect');
const { parseAnlz, selectBands } = require('./anlz');
const { normalizeTrack } = require('./library');

function ipv4Interfaces() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) out.push({ name, info });
    }
  }
  return out;
}

class ProlinkService extends EventEmitter {
  constructor({ engine, settings, logger } = {}) {
    super();
    this.engine = engine;
    this.settings = settings || {};
    this.logger = logger || console;
    this.network = null;
    this.connecting = false;
    this.connected = false;
    this.error = null;
    this.devices = new Map();
    this.trackKeys = new Map();
    this.trackCache = new Map();
    this.loadTokens = new Map();
    this.pending = new Map();
    this.retryAfter = new Map();
    this.statusByDeck = new Map();
    this.startedAt = 0;
    this.runId = 0;
  }

  interfaces() {
    return ipv4Interfaces().map(({ name, info }) => ({ name, address: info.address, cidr: info.cidr, mac: info.mac }));
  }

  async start() {
    if (this.connecting) return;
    if (this.connected && this.network?.isConnected?.()) { this.emitState(); return; }
    this.connecting = true;
    this.error = null;
    const runId = ++this.runId;
    try {
      const all = ipv4Interfaces();
      const chosenName = this.settings.interface;
      const chosen = all.find((i) => i.name === chosenName) || all.find((i) => i.name === 'en0') || all[0];
      if (!chosen) throw new Error('No active IPv4 network interface found. Connect this computer to the same Wi-Fi/switch as the CDJs.');
      const network = await bringOnline({
        iface: chosen.info,
        vcdjId: Number(this.settings.vcdjId || 5),
        vcdjName: 'Prolink Lights',
        fullStartup: this.settings.fullStartup !== false,
      });
      this.network = network;
      this.interfaceName = chosen.name;
      this.interfaceAddress = chosen.info.address;

      // Every callback is tied to the run that created it. The library's
      // DeviceManager can still fire a 10 s disconnect timeout after close();
      // that old callback must never clear a track loaded by a new session.
      network.deviceManager.on('connected', (device) => {
        if (this.runId !== runId) return;
        this.devices.set(device.id, { id: device.id, name: device.name, ip: device.ip?.address || String(device.ip), type: device.type });
        this.emitState();
      });
      network.deviceManager.on('disconnected', (device) => {
        if (this.runId !== runId) return;
        this.devices.delete(device.id);
        if (this.engine) this.engine.clearTrack(device.id);
        this.trackKeys.delete(device.id);
        this.emitState();
      });
      // Populate any devices already present.
      for (const device of network.deviceManager.devices.values()) {
        this.devices.set(device.id, { id: device.id, name: device.name, ip: device.ip?.address || String(device.ip), type: device.type });
      }

      network.connect();
      await new Promise((r) => setTimeout(r, 150));
      if (!network.isConnected()) throw new Error('Pro DJ Link could not connect.');
      const se = network.statusEmitter;
      const pe = network.positionEmitter;
      if (se) {
        se.on('status', (status) => { if (this.runId === runId) this.onStatus(status); });
        se.on('onAir', (status) => { if (this.runId === runId) this.emit('onAir', status); });
      }
      if (pe) {
        pe.on('position', (position) => { if (this.runId === runId) this.onPosition(position); });
      }
      this.connected = true;
      this.startedAt = Date.now();
      this.emitState();
    } catch (err) {
      if (this.runId !== runId) return;
      this.error = err.message || String(err);
      this.connected = false;
      this.logger.error?.('[prolink]', err);
      // Stop any partially-started announcer before dropping the network.
      // Closing only the sockets leaves the library's keep-alive timer running
      // and it later throws ERR_SOCKET_DGRAM_NOT_RUNNING.
      try { this.network?.disconnect?.(); } catch { /* not configured */ }
      try { await this.network?.close?.(); } catch { /* already closed */ }
      this.network = null;
      this.emitState();
    } finally {
      if (this.runId === runId) this.connecting = false;
    }
  }

  onStatus(status) {
    if (!status || !status.deviceId) return;
    const deckId = status.deviceId;
    // Mixers and the rekordbox software also put status-like packets on the
    // wire. Only real players become lighting decks.
    const networkDevice = this.network?.deviceManager?.devices?.get(deckId);
    if (networkDevice && networkDevice.type !== DeviceType.CDJ) {
      this.engine?.removeDeck(deckId);
      return;
    }
    this.statusByDeck.set(deckId, status);
    // The link library reports pitch as a percentage (+3.26 -> 3.26), whereas
    // the show engine wants a multiplier (1.0326) and an effective BPM.
    const pitchMultiplier = 1 + (Number(status.effectivePitch) || 0) / 100;
    const effectiveBpm = status.trackBPM != null ? status.trackBPM * pitchMultiplier : null;
    if (this.engine) this.engine.ingestStatus(deckId, {
      playState: status.playState,
      trackId: status.trackId,
      trackBPM: status.trackBPM,
      effectivePitch: pitchMultiplier,
      effectiveBpm,
      isOnAir: status.isOnAir,
      isMaster: status.isMaster,
      isSync: status.isSync,
      beat: status.beat,
      beatInMeasure: status.beatInMeasure,
      beatsUntilCue: status.beatsUntilCue,
      isEmergencyMode: status.isEmergencyMode,
      trackDeviceId: status.trackDeviceId,
      trackSlot: status.trackSlot,
      trackType: status.trackType,
    });

    const key = `${status.trackId}|${status.trackDeviceId}|${status.trackSlot}|${status.trackType}`;
    const prev = this.trackKeys.get(deckId);
    if (status.trackId === 0 || status.trackType === TrackType.None) {
      if (prev !== '0|0|0|0') {
        this.trackKeys.set(deckId, '0|0|0|0');
        this.pending.delete(deckId);
        this.loadTokens.set(deckId, (this.loadTokens.get(deckId) || 0) + 1);
        this.engine?.clearTrack(deckId);
      }
    } else if (prev !== key) {
      const retry = this.retryAfter.get(deckId);
      if (retry && retry.key === key && Date.now() < retry.at) {
        // Back off before retrying a failed metadata fetch; otherwise every
        // 5 Hz status packet would hammer NFS and the remote database.
      } else {
        this.trackKeys.set(deckId, key);
        const token = (this.loadTokens.get(deckId) || 0) + 1;
        this.loadTokens.set(deckId, token);
        this.pending.set(deckId, { key, at: Date.now(), title: '' });
        this.engine?.clearTrack(deckId);
        this.emitState();
        this.loadTrack(deckId, status, key, token).catch((err) => {
          this.logger.error?.('[prolink] loadTrack', err);
          if (this.loadTokens.get(deckId) === token) {
            this.pending.delete(deckId);
            this.error = err.message;
            this.retryAfter.set(deckId, { key, at: Date.now() + 3500 });
            this.trackKeys.delete(deckId);
            this.emit('track-load-error', { deckId, message: err.message, status });
            this.emitState();
          }
        });
      }
    }
    // Do not broadcast a full snapshot on every 5 Hz status packet. The 10 Hz
    // frame message already carries decks; state snapshots are for structural
    // changes (track load, device connect, pending work, link status).
  }

  onPosition(position) {
    if (!position || !position.deviceId) return;
    this.engine?.ingestPosition(position.deviceId, position, Date.now());
  }

  async loadTrack(deckId, status, key, token) {
    const runId = this.runId;
    if (!this.network) throw new Error('Pro DJ Link is offline');
    const deviceId = status.trackDeviceId || status.deviceId;
    const slot = status.trackSlot;
    const trackType = status.trackType;
    const cacheKey = `${deviceId}:${slot}:${trackType}:${status.trackId}`;
    let normalized = this.trackCache.get(cacheKey);
    if (!normalized) {
      const opts = {
        deviceId, trackSlot: slot, trackType, trackId: status.trackId,
        trackBPM: status.trackBPM ?? null,
      };
      let track = null;
      let lastErr = null;
      try {
        if (this.network.db) track = await this.network.db.getMetadata(opts);
      } catch (err) { lastErr = err; }
      if (!track && this.network.localdb && (slot === MediaSlot.USB || slot === MediaSlot.SD)) {
        try {
          const lookup = await this.network.localdb.findTrack(deviceId, slot, status.trackId, { trackBPM: status.trackBPM ?? null });
          track = lookup?.track || null;
        } catch (err) { lastErr = err; }
      }
      if (!track) throw new Error(lastErr?.message || 'The player did not return metadata for this track.');

      // Read raw EXT (phrases/cues/waveform) and optional 2EX (3-band
      // spectrum) analysis. The networking library exposes these, but its phrase
      // parser currently returns an empty list for real rekordbox 7 exports, so
      // we parse them ourselves.
      let ext = null;
      let ext2 = null;
      const canLocal = slot === MediaSlot.USB || slot === MediaSlot.SD;
      if (canLocal && track.analyzePath) {
        try {
          const device = await this.network.deviceManager.getDeviceEnsured(deviceId, 3000);
          if (device) {
            const fetchAnlz = async (suffix, optional) => {
              try {
                const buf = await fetchFile({ device, slot, path: track.analyzePath + suffix });
                return buf ? parseAnlz(buf) : null;
              } catch (err) {
                // .2EX is optional (older exports only have .EXT), so it must
                // never prevent the track from loading. Fetch both files in
                // parallel to keep the NFS round trips off the critical path.
                if (optional) this.logger.debug?.('[prolink] raw 2EX fetch failed', err.message);
                else this.logger.warn?.('[prolink] raw EXT fetch failed', err.message);
                return null;
              }
            };
            [ext, ext2] = await Promise.all([
              fetchAnlz('.EXT', false),
              fetchAnlz('.2EX', true),
            ]);
          }
        } catch (err) {
          this.logger.warn?.('[prolink] raw analysis fetch failed', err.message);
        }
      }
      const bands = selectBands(ext2, ext);
      const structure = ext?.songStructure || track.songStructure || null;
      const cues = ext?.cues?.length ? ext.cues : (track.cueAndLoops || []);
      normalized = normalizeTrack({
        ...track,
        analyzePath: track.analyzePath,
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        key: track.key,
        duration: track.duration,
        tempo: track.tempo || status.trackBPM,
        beatGrid: track.beatGrid,
        waveformHd: track.waveformHd,
        waveform: ext?.waveform?.length ? ext.waveform : undefined,
        spectrum: bands,
        cueAndLoops: cues,
        songStructure: structure,
        bpm: status.trackBPM || track.tempo,
      }, {
        beatGrid: track.beatGrid,
        cues,
        songStructure: structure,
        waveform: ext?.waveform?.length ? ext.waveform : undefined,
        spectrum: bands,
        source: 'prolink',
      });
      // If the track came over LINK export, there is no local ANLZ path to
      // read; still retain metadata/beat grid if the remote DB supplied one.
      this.trackCache.set(cacheKey, normalized);
      if (this.trackCache.size > 160) {
        const first = this.trackCache.keys().next().value;
        if (first !== undefined) this.trackCache.delete(first);
      }
    }
    if (this.runId !== runId || this.loadTokens.get(deckId) !== token) return; // stale service or a newer load
    this.engine?.setTrack(deckId, normalized, Date.now());
    this.pending.delete(deckId);
    this.retryAfter.delete(deckId);
    this.emitState();
  }

  emitState() {
    this.emit('state', {
      connected: this.connected,
      connecting: this.connecting,
      error: this.error,
      interface: this.interfaceName || null,
      address: this.interfaceAddress || null,
      devices: [...this.devices.values()],
      pending: [...this.pending.entries()].map(([deckId, p]) => ({ deckId, at: p.at })),
      startedAt: this.startedAt,
    });
  }

  async stop() {
    this.connected = false;
    this.runId++;
    const net = this.network;
    this.network = null;
    this.trackKeys.clear();
    this.loadTokens.clear();
    this.statusByDeck.clear();
    this.pending.clear();
    this.devices.clear();
    this.retryAfter.clear();
    // disconnect() stops the announcer/heartbeat timers; close() then releases
    // the sockets. Skipping disconnect is what made a Reconnect click crash the
    // server: the old keep-alive timer kept writing to a closed UDP socket.
    try { net?.disconnect?.(); } catch { /* not configured */ }
    try { await net?.close?.(); } catch { /* ignore */ }
    this.emitState();
  }
}

module.exports = { ProlinkService, ipv4Interfaces };
