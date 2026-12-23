'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { waveformDetailPayload } = require('../src/waveformDetail');

test('waveform detail packs low/mid/high bands into compact base64', () => {
  const track = {
    id: 'track-1',
    spectrumHd: {
      low: [0, 0.5, 1],
      mid: [0.25, 0.75, 0],
      high: [1, 0.125, 0.5],
    },
  };
  const payload = waveformDetailPayload(track);
  assert.equal(payload.available, true);
  assert.equal(payload.trackId, 'track-1');
  assert.equal(payload.count, 3);
  assert.equal(payload.source, 'spectrumHd');
  const bytes = Buffer.from(payload.data, 'base64');
  assert.deepEqual([...bytes], [0, 64, 255, 128, 191, 32, 255, 0, 128]);
});

test('waveform detail falls back to the 900-point spectrum and reports absence', () => {
  const fallback = waveformDetailPayload({
    id: 2,
    spectrum: { low: [0.1], mid: [0.2], high: [0.3] },
  });
  assert.equal(fallback.available, true);
  assert.equal(fallback.source, 'spectrum');
  assert.equal(fallback.count, 1);

  assert.deepEqual(waveformDetailPayload({ id: 3 }), { available: false, trackId: 3 });
  assert.deepEqual(waveformDetailPayload(null), { available: false });
});
