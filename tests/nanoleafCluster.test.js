'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNanoleafLayout, combineLayouts } = require('../src/layout');
const { NanoleafCluster } = require('../src/nanoleafCluster');

function layout(ids, shapeType = 7) {
  return normalizeNanoleafLayout({
    positionData: ids.map((id, i) => ({ panelId: id, x: i * 100, y: 0, o: 0, shapeType })),
  });
}

test('layout ignores controller id 0 and control/power shapes', () => {
  const l = normalizeNanoleafLayout({
    positionData: [
      { panelId: 0, x: 0, y: 0, o: 0, shapeType: 7 },
      { panelId: 3, x: 0, y: 100, o: 0, shapeType: 3 },
      { panelId: 9, x: 100, y: 0, o: 0, shapeType: 0 },
    ],
  });
  assert.deepEqual(l.panels.map((p) => p.id), [9]);
  assert.equal(l.panels[0].shapeType, 0);
});

test('combineLayouts tiles controllers and preserves local geometry', () => {
  const l1 = layout([11, 12]);
  const l2 = layout([21, 22]);
  const combined = combineLayouts([
    { ip: '10.0.0.1', layout: l1, connected: true },
    { ip: '10.0.0.2', layout: l2, connected: true },
  ]);
  assert.equal(combined.panels.length, 4);
  assert.equal(combined.controllerCount, 2);
  assert.deepEqual(combined.panels.map((p) => p.localId), [11, 12, 21, 22]);
  assert.deepEqual(combined.panels.map((p) => p.controllerIndex), [0, 0, 1, 1]);
  // Local radius/angle is retained for the effect, while display coordinates
  // are tiled so the controllers do not overlap in the dashboard.
  assert.equal(combined.panels[0].angle, l1.panels[0].angle);
  assert.notEqual(combined.panels[2].x, l2.panels[0].x);
});

test('cluster splits one aggregate frame back to each controller', () => {
  const cluster = new NanoleafCluster();
  const sent = [];
  for (const [ip, ids] of [['10.0.0.1', [11, 12]], ['10.0.0.2', [21, 22]]]) {
    const svc = cluster.addController({ ip, token: 'x' });
    svc.connected = true;
    svc.streaming = true;
    svc.layout = layout(ids);
    svc.panelIds = svc.layout.panels.map((p) => p.id);
    svc.sendFrame = (colors, transition) => { sent.push({ ip, colors, transition }); return colors.length; };
  }
  cluster.refreshAggregate();
  assert.equal(cluster.layout.panels.length, 4);
  const colors = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]];
  const n = cluster.sendFrame(colors, 0);
  assert.equal(n, 4);
  const a = sent.find((x) => x.ip === '10.0.0.1');
  const b = sent.find((x) => x.ip === '10.0.0.2');
  assert.deepEqual(a.colors, [[1, 2, 3], [4, 5, 6]]);
  assert.deepEqual(b.colors, [[7, 8, 9], [10, 11, 12]]);
  assert.equal(a.transition, 0);
});
