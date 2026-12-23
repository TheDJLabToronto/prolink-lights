'use strict';

const path = require('path');
const { Worker } = require('worker_threads');

class LibraryService {
  constructor() {
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.state = { volumes: [], open: null, error: null, configured: null };
  }

  ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(path.join(__dirname, 'libraryWorker.js'));
    this.worker.on('message', (msg) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result); else p.reject(new Error(msg.error || 'Library worker error'));
    });
    this.worker.on('error', (err) => {
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.state.error = err.message;
      this.worker = null;
    });
    this.worker.on('exit', () => {
      this.worker = null;
      for (const p of this.pending.values()) p.reject(new Error('Library worker stopped'));
      this.pending.clear();
    });
  }

  call(method, args) {
    this.ensureWorker();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, method, args });
    });
  }

  async open(volume) {
    this.state.error = null;
    try {
      // A first open of removable media can sit behind a macOS TCC prompt.
      // Only this worker is blocked; the dashboard and light loop continue.
      const res = await this.call('open', { volume });
      this.state.volumes = res.volumes || [];
      this.state.open = res.volume;
      this.state.error = null;
      return res;
    } catch (err) {
      this.state.error = err.message;
      throw err;
    }
  }

  list(query) {
    return this.call('list', { query });
  }

  loadTrack(id) {
    return this.call('loadTrack', { id });
  }

  isOpen() { return !!this.state.open; }

  close() {
    if (this.worker) {
      this.worker.terminate().catch(() => {});
      this.worker = null;
    }
  }
}

module.exports = { LibraryService };
