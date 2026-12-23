'use strict';

function clamp(v, a = 0, b = 1) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
function mod(n, m) { return ((n % m) + m) % m; }

function hexToRgb(hex) {
  if (Array.isArray(hex)) return hex;
  const s = String(hex).replace('#', '');
  const n = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.padEnd(6, '0').slice(0, 6);
  return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
}
function rgbToHex(rgb) {
  return '#' + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}
function mixRgb(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  const k = clamp(t);
  return [A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k];
}
function scaleRgb(rgb, k) { return [rgb[0] * k, rgb[1] * k, rgb[2] * k]; }
function addRgb(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function multiplyRgb(a, b) { return [a[0] * b[0], a[1] * b[1], a[2] * b[2]]; }

function rgbToHsl(rgb) {
  const r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4;
    }
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb(hsl) {
  let [h, s, l] = hsl;
  h = mod(h, 1);
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = mod(t, 1);
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
function shiftHue(rgb, degrees) {
  const hsl = rgbToHsl(hexToRgb(rgb));
  hsl[0] = mod(hsl[0] + degrees / 360, 1);
  return hslToRgb(hsl);
}
function saturate(rgb, amount) {
  const hsl = rgbToHsl(hexToRgb(rgb));
  hsl[1] = clamp(hsl[1] * amount);
  return hslToRgb(hsl);
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(str).length; i++) {
    h ^= String(str).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function seededUnit(seed) {
  let t = (seed + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function beatAt(grid, positionMs) {
  if (!Array.isArray(grid) || !grid.length) return null;
  // Binary search for the last beat at or before the playhead.
  let lo = 0, hi = grid.length - 1;
  if (positionMs < grid[0].offset) return { index: -1, entry: grid[0], phase: 0, before: true };
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (grid[mid].offset <= positionMs) lo = mid; else hi = mid - 1;
  }
  const cur = grid[lo];
  const next = grid[lo + 1];
  const interval = next ? next.offset - cur.offset : 60000 / cur.bpm;
  const phase = clamp((positionMs - cur.offset) / Math.max(1, interval), 0, 1);
  return { index: lo, entry: cur, next, interval, phase };
}

module.exports = {
  clamp, lerp, smoothstep, mod, hexToRgb, rgbToHex, mixRgb, scaleRgb, addRgb,
  multiplyRgb, rgbToHsl, hslToRgb, shiftHue, saturate, hashString, seededUnit, beatAt,
};
