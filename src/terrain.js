// Terrain height field + road network layout (pure data, no rendering).
import * as THREE from 'three';
import { makeNoise2D, fbm } from './noise.js';

export const HALF = 1200;          // world spans [-1200, 1200] metres on X and Z
export const ES = 8;               // height-grid spacing (m)
export const N = HALF * 2 / ES + 1; // 301 samples per side
export const CITY = 407;           // half-size of the flat downtown asphalt area
export const GRID = 100;           // city street spacing
export const STREET_HW = 7;        // city street half width
export const LAKE = { x: -820, z: 700, r: 140, level: -2 };

const nA = makeNoise2D(1337), nB = makeNoise2D(9001), nC = makeNoise2D(77);
export const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const lerp = (a, b, t) => a + (b - a) * t;

/** Natural terrain before roads are cut in. */
export function baseHeight(x, z) {
  const r = Math.max(Math.abs(x), Math.abs(z));
  let h = (fbm(nA, x / 480, z / 480, 5) * 60 + fbm(nB, x / 140, z / 140, 3) * 5) * smooth(430, 760, r);
  const ridge = 1 - Math.abs(fbm(nC, x / 340 + 3.1, z / 340 - 1.7, 5));
  h += smooth(830, 1190, r) * (45 + ridge * ridge * 170);
  const d = Math.hypot(x - LAKE.x, z - LAKE.z);
  if (d < LAKE.r * 2) {
    const bowl = LAKE.level - 7 * (1 - smooth(0, LAKE.r, d));
    const rim = Math.max(h, LAKE.level + 1.5);
    h = lerp(bowl, rim, smooth(LAKE.r * 0.8, LAKE.r * 1.9, d));
  }
  return h;
}

// ------------------------------------------------------------------ roads
export const roads = [];

function curvePoints(ctrl, closed, step) {
  const c = new THREE.CatmullRomCurve3(ctrl.map(p => new THREE.Vector3(p[0], 0, p[1])), closed, 'centripetal');
  const n = Math.max(2, Math.round(c.getLength() / step));
  const sp = c.getSpacedPoints(n);
  if (closed) sp.pop();
  return sp.map(v => ({ x: v.x, z: v.z }));
}

function smoothArray(y, closed, w, passes) {
  const n = y.length;
  for (let p = 0; p < passes; p++) {
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let k = -w; k <= w; k++) {
        let j = i + k;
        if (closed) j = (j + n) % n; else if (j < 0 || j >= n) continue;
        s += y[j]; c++;
      }
      out[i] = s / c;
    }
    y = out;
  }
  return y;
}

function addRoad({ name, pts, closed = false, hw, kind, y }) {
  const road = { name, pts, closed, hw, kind, y };
  roads.push(road);
  return road;
}

function nearestIndex(pts, fn) {
  let best = 0, bv = Infinity;
  pts.forEach((p, i) => { const v = fn(p); if (v < bv) { bv = v; best = i; } });
  return best;
}

function trimNear(pts, cx, cz, r) {
  return pts.filter(p => Math.hypot(p.x - cx, p.z - cz) > r);
}

function buildRoadLayout() {
  // City street grid (flat, y = 0)
  for (let c = -400; c <= 400; c += GRID) {
    const ptsV = [], ptsH = [];
    for (let s = -CITY; s <= CITY + 0.01; s += 20) { ptsV.push({ x: c, z: s }); ptsH.push({ x: s, z: c }); }
    addRoad({ name: 'street', pts: ptsV, hw: STREET_HW, kind: 'city', y: ptsV.map(() => 0) });
    addRoad({ name: 'street', pts: ptsH, hw: STREET_HW, kind: 'city', y: ptsH.map(() => 0) });
  }

  // Ring highway around downtown
  const ctrl = [];
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2;
    const r = 730 + 55 * Math.sin(3 * a + 1) + 30 * Math.cos(5 * a);
    ctrl.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const ringPts = curvePoints(ctrl, true, 4);
  let ringY = smoothArray(ringPts.map(p => baseHeight(p.x, p.z)), true, 14, 4);
  const ring = addRoad({ name: '环城高速', pts: ringPts, closed: true, hw: 9, kind: 'highway', y: ringY });

  const ringAt = (fn) => { const i = nearestIndex(ringPts, fn); return { i, p: ringPts[i], y: ringY[i] }; };

  // Avenues connecting the city to the ring (overlap 6m inside city edge for a seamless join)
  const C0 = CITY - 6;
  const dirs = [
    { start: [0, -C0], fn: p => (p.z < 0 ? Math.abs(p.x) : 1e9), bend: [18, 0] },
    { start: [0, C0], fn: p => (p.z > 0 ? Math.abs(p.x) : 1e9), bend: [-18, 0] },
    { start: [C0, 0], fn: p => (p.x > 0 ? Math.abs(p.z) : 1e9), bend: [0, 18] },
    { start: [-C0, 0], fn: p => (p.x < 0 ? Math.abs(p.z) : 1e9), bend: [0, -18] },
  ];
  for (const d of dirs) {
    const e = ringAt(d.fn);
    const sx = d.start[0], sz = d.start[1];
    const ux = Math.sign(sx), uz = Math.sign(sz);
    const ctl = [[sx, sz], [sx + ux * 60, sz + uz * 60], [(sx + e.p.x) / 2 + d.bend[0], (sz + e.p.z) / 2 + d.bend[1]], [e.p.x, e.p.z]];
    let pts = curvePoints(ctl, false, 4);
    pts = trimNear(pts, e.p.x, e.p.z, ring.hw - 0.5);
    let y = smoothArray(pts.map(p => baseHeight(p.x, p.z)), false, 10, 3);
    const a0 = 0 - y[0], a1 = e.y - y[y.length - 1];
    y = y.map((v, i) => { const t = i / (y.length - 1); return v + a0 * (1 - t) + a1 * t; });
    addRoad({ name: '城市快速路', pts, hw: 6.5, kind: 'avenue', y });
  }

  // Mountain switchback road up to a summit viewpoint (NE)
  {
    const e = ringAt(p => Math.hypot(p.x - 520, p.z + 520));
    const ctl = [[e.p.x, e.p.z], [e.p.x + 110, e.p.z - 100], [790, -720], [905, -790], [880, -905], [965, -965], [1055, -925], [1100, -1040], [1000, -1100]];
    let pts = trimNear(curvePoints(ctl, false, 4), e.p.x, e.p.z, ring.hw - 0.5);
    let y = smoothArray(pts.map(p => baseHeight(p.x, p.z)), false, 8, 3);
    y[0] = e.y;
    const g = 0.11 * 4; // max grade 11 %
    for (let i = 1; i < y.length; i++) y[i] = Math.min(y[i - 1] + g, Math.max(y[i - 1] - g, y[i]));
    y = smoothArray(y, false, 4, 2); y[0] = e.y;
    addRoad({ name: '盘山公路', pts, hw: 4.5, kind: 'mountain', y });
  }

  // Lake road (SW)
  {
    const e = ringAt(p => Math.hypot(p.x + 540, p.z - 500));
    const ctl = [[e.p.x, e.p.z], [e.p.x - 70, e.p.z + 40], [-690, 560], [-655, 640], [-690, 720]];
    let pts = trimNear(curvePoints(ctl, false, 4), e.p.x, e.p.z, ring.hw - 0.5);
    let y = smoothArray(pts.map(p => baseHeight(p.x, p.z)), false, 8, 3);
    const a0 = e.y - y[0];
    y = y.map((v, i) => Math.max(LAKE.level + 1.2, v + a0 * (1 - i / (y.length - 1))));
    addRoad({ name: '湖滨路', pts, hw: 4.5, kind: 'mountain', y });
  }
}
buildRoadLayout();

// ------------------------------------------------------------------ spatial hash of road segments
const CELL = 40, HC = Math.ceil((2 * HALF) / CELL) + 1;
const cells = new Array(HC * HC);
const INFL = 30;

function cellIndex(x, z) {
  const i = Math.floor((x + HALF) / CELL), j = Math.floor((z + HALF) / CELL);
  if (i < 0 || j < 0 || i >= HC || j >= HC) return -1;
  return j * HC + i;
}
for (const road of roads) {
  const p = road.pts, n = p.length, segs = road.closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const a = p[k], b = p[(k + 1) % n];
    const s = { ax: a.x, az: a.z, bx: b.x, bz: b.z, ay: road.y[k], by: road.y[(k + 1) % n], hw: road.hw, road, k };
    const pad = road.hw + INFL + 2;
    const i0 = Math.floor((Math.min(a.x, b.x) - pad + HALF) / CELL), i1 = Math.floor((Math.max(a.x, b.x) + pad + HALF) / CELL);
    const j0 = Math.floor((Math.min(a.z, b.z) - pad + HALF) / CELL), j1 = Math.floor((Math.max(a.z, b.z) + pad + HALF) / CELL);
    for (let j = Math.max(0, j0); j <= Math.min(HC - 1, j1); j++)
      for (let i = Math.max(0, i0); i <= Math.min(HC - 1, i1); i++) (cells[j * HC + i] ||= []).push(s);
  }
}

/** Nearest road info at (x,z): edge = distance past the road edge (negative = on the road). */
export function roadQuery(x, z) {
  const ci = cellIndex(x, z);
  if (ci < 0 || !cells[ci]) return null;
  let best = null, bestE = Infinity;
  for (const s of cells[ci]) {
    const dx = s.bx - s.ax, dz = s.bz - s.az;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (s.ax + dx * t), z - (s.az + dz * t));
    const e = d - s.hw;
    if (e < bestE) { bestE = e; best = { d, edge: e, y: s.ay + (s.by - s.ay) * t, seg: s, t }; }
  }
  return best;
}

function terrainHeightRaw(x, z) {
  const b = baseHeight(x, z);
  const q = roadQuery(x, z);
  if (!q) return b;
  return lerp(q.y, b, smooth(2.5, INFL - 2, q.edge));
}

// ------------------------------------------------------------------ height grid
export const heights = new Float32Array(N * N);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) heights[j * N + i] = terrainHeightRaw(-HALF + i * ES, -HALF + j * ES);

export function sampleHeight(x, z) {
  const fx = (x + HALF) / ES, fz = (z + HALF) / ES;
  const i = Math.min(N - 2, Math.max(0, Math.floor(fx))), j = Math.min(N - 2, Math.max(0, Math.floor(fz)));
  const tx = Math.min(1, Math.max(0, fx - i)), tz = Math.min(1, Math.max(0, fz - j));
  const h00 = heights[j * N + i], h10 = heights[j * N + i + 1], h01 = heights[(j + 1) * N + i], h11 = heights[(j + 1) * N + i + 1];
  return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), tz);
}

export function slopeAt(x, z) {
  const e = ES;
  const dx = (sampleHeight(x + e, z) - sampleHeight(x - e, z)) / (2 * e);
  const dz = (sampleHeight(x, z + e) - sampleHeight(x, z - e)) / (2 * e);
  return Math.hypot(dx, dz);
}

/** Point + heading on the nearest road (used for respawn). */
export function nearestRoadPose(x, z) {
  let best = null, bd = Infinity;
  for (const road of roads) {
    const p = road.pts;
    for (let k = 0; k < p.length - 1; k++) {
      const d = (p[k].x - x) ** 2 + (p[k].z - z) ** 2;
      if (d < bd) { bd = d; best = { road, k }; }
    }
  }
  const { road, k } = best;
  const a = road.pts[k], b = road.pts[k + 1];
  const tx = b.x - a.x, tz = b.z - a.z, L = Math.hypot(tx, tz) || 1;
  // right-hand traffic: drive in the right half of the road
  const rx = -tz / L, rz = tx / L;
  const off = road.hw * 0.45;
  return { x: a.x + rx * off, z: a.z + rz * off, heading: Math.atan2(-tx, -tz) };
}
