'use strict';

// USB library I/O runs here so a macOS removable-volume permission prompt can
// never freeze the live lighting loop in the main server process.
const { parentPort } = require('worker_threads');
const { LocalLibrary } = require('./library');

const lib = new LocalLibrary({});
let openVolume = null;

parentPort.on('message', async (msg) => {
  const { id, method, args } = msg || {};
  try {
    let result;
    if (method === 'open') {
      const vol = lib.open(args?.volume);
      openVolume = vol;
      result = { volume: vol, count: lib.list().length, volumes: lib.volumes };
    } else if (method === 'list') {
      result = lib.list(args?.query || '');
    } else if (method === 'loadTrack') {
      result = lib.loadTrack(args?.id);
    } else if (method === 'status') {
      result = { volume: openVolume, volumes: lib.volumes };
    } else {
      throw new Error(`Unknown library method: ${method}`);
    }
    parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
});
