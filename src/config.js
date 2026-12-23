'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.PROLINK_LIGHTS_DATA || path.join(__dirname, '..', 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

const DEFAULTS = {
  nanoleaf: { ip: '', token: '', name: '' },
  show: { theme: 'auto', brightness: 0.82, intensity: 0.7, punch: true, blackout: false, motion: 1 },
  prolink: { interface: '', vcdjId: 5, enabled: true, fullStartup: true },
  library: { volume: '' },
  govee: { enabled: true, devices: [], discovery: true, turnOffOnStart: true, apiKey: '', mapSubnets: [] },
  ui: { mode: 'live' },
};

function deepMerge(base, patch) {
  if (Array.isArray(base) || Array.isArray(patch)) return patch === undefined ? base : patch;
  if (base && patch && typeof base === 'object' && typeof patch === 'object') {
    const out = { ...base };
    for (const k of Object.keys(patch)) out[k] = k in base ? deepMerge(base[k], patch[k]) : patch[k];
    return out;
  }
  return patch === undefined ? base : patch;
}

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* first run */ }
  return deepMerge(DEFAULTS, cfg || {});
}

function saveConfig(cfg) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch { /* ignore */ }
}

module.exports = { DATA_DIR, CONFIG_PATH, DEFAULTS, loadConfig, saveConfig, deepMerge };
