#!/usr/bin/env node
'use strict';
// Optional unattended pairing helper: while it runs, hold the Nanoleaf
// controller's power button for 5–7 s. The first controller that enters
// pairing mode is paired and connected to the running dashboard.
const args = process.argv.slice(2);
const appPort = Number(process.env.PRO_LIGHTS_PORT || 4780);
const timeoutMin = Number(args.shift() || 10);
const ips = args;
if (!ips.length) { console.error('usage: pair-watch.js MINUTES IP...'); process.exit(2); }
const deadline = Date.now() + timeoutMin * 60000;
let pending = [...ips];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function tryPair(ip) {
  try {
    const res = await fetch(`http://${ip}:16021/api/v1/new`, { method: 'POST', signal: AbortSignal.timeout(1300) });
    if (res.status === 200) {
      const data = await res.json();
      if (data.auth_token) return data.auth_token;
    }
  } catch { /* not in pairing mode or offline */ }
  return null;
}
(async () => {
  console.log(`Watching ${pending.join(', ')} for Nanoleaf pairing mode for ${timeoutMin} minutes…`);
  while (Date.now() < deadline && pending.length) {
    for (const ip of [...pending]) {
      const token = await tryPair(ip);
      if (!token) continue;
      console.log(`Got pairing token from ${ip}; adding to dashboard…`);
      try {
        const r = await fetch(`http://127.0.0.1:${appPort}/api/nanoleaf/connect`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip, token }), signal: AbortSignal.timeout(15000),
        });
        const txt = await r.text();
        console.log(`Connect result (${r.status}): ${txt.slice(0, 200)}`);
        if (r.ok) pending = pending.filter((x) => x !== ip);
      } catch (err) { console.log('connect failed', err.message); }
    }
  }
  if (!pending.length) { console.log('All controllers paired.'); process.exit(0); }
  console.log('Pairing watch timed out. Still waiting for: ' + pending.join(', '));
  process.exit(1);
})();
