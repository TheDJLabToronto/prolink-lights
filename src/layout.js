'use strict';

// Geometry helpers shared by the real Nanoleaf layout and the demo layout
// used before a panel controller has been paired.

function finalize(panels, meta = {}) {
  if (!panels.length) {
    return { ...meta, panels: [], width: 1, height: 1, demo: !!meta.demo };
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of panels) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const halfW = Math.max(1, (maxX - minX) / 2);
  const halfH = Math.max(1, (maxY - minY) / 2);
  const radius = Math.max(halfW, halfH);
  const out = panels.map((p) => {
    const nx = (p.x - cx) / radius;
    const ny = (p.y - cy) / radius;
    return {
      ...p,
      x: nx,
      y: -ny,
      radius: Math.min(1.35, Math.hypot(nx, ny)),
      angle: Math.atan2(-ny, nx),
    };
  });
  return {
    ...meta,
    panels: out,
    width: Math.max(1, Math.max(maxX - minX, maxY - minY)),
    height: Math.max(1, Math.max(maxY - minY, maxX - minX)),
    radius,
    demo: !!meta.demo,
  };
}

// Panel ids 0 and the controller/power/sensor modules are not addressable
// light panels. Sending colors for them makes the real layout look wrong (and
// wastes two entries in every extControl frame).
const NON_LIGHT_SHAPES = new Set([1, 3, 4, 5]);

function normalizeNanoleafLayout(raw) {
  const data = raw?.positionData || raw?.panels || [];
  const panels = data.map((p) => ({
    id: p.panelId ?? p.id,
    x: Number(p.x ?? 0),
    y: Number(p.y ?? 0),
    orientation: Number(p.o ?? p.orientation ?? 0),
    shapeType: Number(p.shapeType ?? 0),
  })).filter((p) => p.id !== undefined && p.id !== null && Number(p.id) !== 0 && !NON_LIGHT_SHAPES.has(Number(p.shapeType) || 0));
  return finalize(panels, {
    name: raw?.name || 'Nanoleaf',
    demo: false,
    sideLength: raw?.sideLength || 0,
    source: 'nanoleaf',
  });
}

// Combine several controllers into one dashboard/output layout. Each controller
// keeps its own local geometry (radius/angle) for show patterns and its own
// subset of panels for the one UDP frame per controller. The displayed x/y is a
// tidy grid of the controller layouts; the Nanoleaf API has no knowledge of how
// separate controllers sit relative to each other in the room.
function combineLayouts(items = []) {
  const layouts = items.filter((i) => i && i.layout && i.layout.panels?.length);
  if (!layouts.length) return null;
  const n = layouts.length;
  const cols = n === 1 ? 1 : 2;
  const rows = Math.ceil(n / cols);
  const GAP = 3.0;
  const panels = [];
  const controllers = [];
  layouts.forEach((item, ci) => {
    const row = Math.floor(ci / cols);
    const rowCount = Math.min(cols, n - row * cols);
    const col = ci - row * cols;
    const cellX = (col - (rowCount - 1) / 2) * GAP;
    const cellY = -(row - (rows - 1) / 2) * GAP;
    controllers.push({
      index: ci, ip: item.ip, name: item.name || `Controller ${ci + 1}`,
      connected: item.connected !== false, streaming: !!item.streaming,
      panelCount: item.layout.panels.length,
      x: cellX, y: cellY, radius: 1.05,
    });
    item.layout.panels.forEach((p, li) => {
      panels.push({
        ...p,
        id: `${ci}:${p.id}`,
        localId: p.id,
        localIndex: li,
        controllerIndex: ci,
        controllerIp: item.ip,
        controllerName: item.name || `Controller ${ci + 1}`,
        // Global x/y for the preview. localX/localY stay per-controller so
        // vertical sweeps and 2D patterns happen inside every setup; radius and
        // angle are also controller-local.
        x: cellX + p.x * 1.05,
        y: cellY + p.y * 1.05,
        localX: p.x,
        localY: p.y,
        radius: p.radius,
        angle: p.angle,
      });
    });
  });
  const controllerCount = layouts.length;
  return {
    name: 'Nanoleaf',
    demo: false,
    source: 'nanoleaf',
    controllerCount,
    controllers,
    panels,
    width: cols * GAP,
    height: rows * GAP,
  };
}

// A 19-cell hexagonal cluster. Good for making the UI legible before the
// actual Nanoleaf layout is known, and used when running the simulator.
function makeDemoLayout() {
  const panels = [];
  const size = 1;
  const cells = [];
  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      const s = -q - r;
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(s)) > 2) continue;
      cells.push([q, r]);
    }
  }
  cells.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]) || a[0] - b[0] || a[1] - b[1]);
  cells.forEach(([q, r], i) => {
    panels.push({
      id: i + 1,
      x: size * 1.5 * q,
      y: size * Math.sqrt(3) * (r + q / 2),
      orientation: 0,
      shapeType: 12,
    });
  });
  return finalize(panels, { name: 'Demo layout', demo: true, source: 'demo', sideLength: 1 });
}

module.exports = { normalizeNanoleafLayout, combineLayouts, makeDemoLayout, finalize, NON_LIGHT_SHAPES };
