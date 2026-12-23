'use strict';

// Compact transport for the touchscreen's scrolling waveform.  The engine
// already has normalized 3-band detail data (PWV7/PWV6 at up to 50 Hz) for the
// light show; this turns it into one base64 block of interleaved 8-bit
// low/mid/high samples so the Brick can draw a CDJ-style detail view without
// putting a huge JSON array into every 5 Hz bootstrap snapshot.
function waveformDetailPayload(track) {
  if (!track) return { available: false };
  const hd = track.spectrumHd;
  const fallback = track.spectrum;
  const bands = hd && Array.isArray(hd.low) && hd.low.length ? hd : fallback;
  if (!bands || !Array.isArray(bands.low) || !Array.isArray(bands.mid) || !Array.isArray(bands.high)) {
    return { available: false, trackId: track.id ?? null };
  }
  const count = Math.min(bands.low.length, bands.mid.length, bands.high.length);
  if (count < 1) return { available: false, trackId: track.id ?? null };
  const buf = Buffer.allocUnsafe(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    buf[o] = Math.max(0, Math.min(255, Math.round(Number(bands.low[i]) * 255)));
    buf[o + 1] = Math.max(0, Math.min(255, Math.round(Number(bands.mid[i]) * 255)));
    buf[o + 2] = Math.max(0, Math.min(255, Math.round(Number(bands.high[i]) * 255)));
  }
  return {
    available: true,
    trackId: track.id ?? null,
    count,
    source: bands === hd ? 'spectrumHd' : 'spectrum',
    encoding: 'base64',
    data: buf.toString('base64'),
  };
}

module.exports = { waveformDetailPayload };
