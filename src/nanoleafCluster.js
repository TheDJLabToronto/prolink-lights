'use strict';

const { EventEmitter } = require('events');
const { Nanoleaf } = require('./nanoleaf');
const { combineLayouts } = require('./layout');

// One app, several Nanoleaf controllers. The cluster owns the aggregate layout
// (all panels, with per-controller local geometry) and fans one composite frame
// out into the correct per-controller extControl frames.
class NanoleafCluster extends EventEmitter {
  constructor({ controllers = [] } = {}) {
    super();
    this.entries = new Map(); // ip -> { service, name }
    this.layout = null;
    this.error = null;
    this.on('streaming', () => this.refreshAggregate());
    for (const c of controllers || []) this.addController(c);
  }

  get controllers() {
    return [...this.entries.values()];
  }
  get services() { return this.controllers.map((e) => e.service); }
  get ip() { return this.primary?.ip || ''; }
  get name() { return this.primary?.name || ''; }
  get panelIds() { return this.layout?.panels.map((p) => p.localId) || []; }
  get panelCount() { return this.layout?.panels.length || 0; }
  get connected() { return this.services.some((s) => s.connected); }
  get streaming() { return this.services.some((s) => s.streaming); }
  get paired() { return this.services.some((s) => s.token); }
  get primary() { return this.services.find((s) => s.connected) || this.services[0] || null; }
  get framesSent() { return this.services.reduce((n, s) => n + s.framesSent, 0); }
  get lastFrameAt() { return Math.max(0, ...this.services.map((s) => s.lastFrameAt || 0)); }

  addController({ ip, token = '', name = '' } = {}) {
    if (!ip) throw new Error('Nanoleaf IP is required');
    const clean = String(ip).trim();
    const existing = this.entries.get(clean);
    if (existing) {
      if (token) existing.service.token = token;
      if (name) existing.service.name = name;
      return existing.service;
    }
    const service = new Nanoleaf({ ip: clean, token, name: name || `Nanoleaf ${clean.split('.').pop()}` });
    service.on('connected', () => { this.refreshAggregate(); this.emit('connected', service.info()); });
    service.on('streaming', (on) => { this.refreshAggregate(); this.emit('streaming', on); });
    this.entries.set(clean, { service, name: service.name });
    return service;
  }

  async refreshStreaming() {
    // Re-assert external control on every currently streaming controller
    // without dropping the aggregate stream or other controllers.
    const results = [];
    for (const { service } of this.entries.values()) {
      if (!service.connected || !service.streaming) continue;
      try {
        await service.enableStreaming({ reassert: true });
        results.push({ ip: service.ip, ok: true });
      } catch (err) {
        results.push({ ip: service.ip, ok: false, error: err.message });
      }
    }
    this.refreshAggregate();
    return results;
  }

  removeController(ip) {
    const entry = this.entries.get(String(ip).trim());
    if (!entry) return false;
    try { entry.service.disableStreaming(true); } catch { /* ignore */ }
    entry.service.removeAllListeners();
    this.entries.delete(String(ip).trim());
    this.refreshAggregate();
    return true;
  }

  // Rebuild the aggregate from controllers that are currently reachable. If a
  // controller fails, it is left in the list with its error while the others
  // keep running.
  refreshAggregate() {
    const items = [];
    for (const { service } of this.entries.values()) {
      if (!service.connected || !service.layout) continue;
      items.push({
        ip: service.ip, name: service.name,
        connected: service.connected, streaming: service.streaming,
        layout: service.layout,
      });
    }
    this.layout = combineLayouts(items);
    this.error = this.services.find((s) => s.error && !s.connected)?.error || null;
    this.emit('layout', this.layout);
  }

  async connectAll({ timeoutMs = 4500 } = {}) {
    const results = [];
    for (const { service } of this.entries.values()) {
      if (!service.token) continue;
      try {
        await Promise.race([
          service.connect(),
          new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out connecting to ${service.ip}`)), timeoutMs)),
        ]);
        results.push({ ip: service.ip, ok: true });
      } catch (err) {
        service.error = err.message || String(err);
        service.connected = false;
        results.push({ ip: service.ip, ok: false, error: service.error });
      }
    }
    this.refreshAggregate();
    return results;
  }

  async enableStreaming() {
    if (!this.connected) throw new Error('No Nanoleaf controller is connected.');
    const failures = [];
    for (const { service } of this.entries.values()) {
      if (!service.connected) continue;
      try { await service.enableStreaming(); }
      catch (err) { failures.push(`${service.ip}: ${err.message}`); }
    }
    this.refreshAggregate();
    if (failures.length && !this.streaming) throw new Error(failures.join('; '));
    return this.streaming;
  }

  async disableStreaming(restore = true) {
    await Promise.all(this.services.map(async (service) => {
      try { await service.disableStreaming(restore); } catch { /* ignore */ }
    }));
    this.refreshAggregate();
  }

  // colors are in aggregate layout panel order (the same order the engine
  // emitted). Split them back across controllers/local panel indices.
  sendFrame(colors = [], transition = 1) {
    const layout = this.layout;
    if (!layout || !layout.panels.length || !colors.length) return 0;
    const byIp = new Map();
    for (let i = 0; i < layout.panels.length; i++) {
      const p = layout.panels[i];
      let list = byIp.get(p.controllerIp);
      if (!list) { list = []; byIp.set(p.controllerIp, list); }
      list[p.localIndex] = colors[i] || [0, 0, 0];
    }
    let sent = 0;
    for (const { service } of this.entries.values()) {
      if (!service.connected || !service.streaming) continue;
      const list = byIp.get(service.ip);
      if (!list) continue;
      const padded = Array.from({ length: service.panelIds.length }, (_, i) => list[i] || [0, 0, 0]);
      sent += service.sendFrame(padded, transition);
    }
    return sent;
  }

  info() {
    return {
      ip: this.ip,
      name: this.name,
      connected: this.connected,
      streaming: this.streaming,
      error: this.error,
      panelCount: this.panelCount,
      panelIds: this.panelIds,
      layout: this.layout,
      effect: this.primary?.state?.effects?.select || null,
      brightness: this.primary?.state?.brightness?.value ?? null,
      on: this.primary?.state?.on?.value ?? null,
      framesSent: this.framesSent,
      lastFrameAt: this.lastFrameAt,
      controllerCount: this.controllers.length,
      paired: this.paired,
      controllers: this.controllers.map(({ service }) => ({
        ip: service.ip,
        name: service.name,
        connected: service.connected,
        streaming: service.streaming,
        paired: !!service.token,
        panelCount: service.panelIds.length,
        error: service.error || null,
        framesSent: service.framesSent,
        lastFrameAt: service.lastFrameAt,
        effect: service.state?.effects?.select || null,
        model: service.model || '',
        extVersion: service.extVersion || 'v2',
        streamPort: service.streamPort || null,
      })),
    };
  }
}

module.exports = { NanoleafCluster };
