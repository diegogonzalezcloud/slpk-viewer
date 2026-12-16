// footprint.js · plan projection of the model on a grid, used to hide the base map under it.
import { mercToLonLat } from '../geo.js';

const MAX_CELLS = 2048;

export class Footprint {
  /** bounds in local Web Mercator metres: [x0, y0, x1, y1]; k = Mercator stretch at the model latitude. */
  constructor(bounds, origin, k) {
    const [x0, y0, x1, y1] = bounds, cell = Math.max(0.4 * k, Math.max(x1 - x0, y1 - y0) / (MAX_CELLS - 8));
    const w = Math.min(MAX_CELLS, Math.ceil((x1 - x0) / cell) + 6), h = Math.min(MAX_CELLS, Math.ceil((y1 - y0) / cell) + 6);
    this.grid = { x0: x0 - 3 * cell, y0: y0 - 3 * cell, cell, w, h };
    this.origin = origin; this.k = k; this.low = new Float32Array(w * h).fill(Infinity);
  }

  /** Returns true if the footprint has grown. */
  add(patch) {
    const { w } = this.grid; let grown = false;
    for (let j = 0; j < patch.h; j++) for (let i = 0; i < patch.w; i++) {
      const z = patch.low[j * patch.w + i], n = (j + patch.j0) * w + i + patch.i0;
      if (z < this.low[n]) { grown ||= this.low[n] === Infinity; this.low[n] = z; }
    }
    return grown;
  }

  /** Closed mask of the covered cells. */
  #mask() {
    const { w, h } = this.grid, m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = this.low[i] < Infinity ? 1 : 0;
    return morph(morph(m, w, h, 1), w, h, 0); // close gaps of one cell
  }

  /** Covered area in m2 (approximate). */
  size() { let n = 0; for (const z of this.low) if (z < Infinity) n++; return n * (this.grid.cell / this.k) ** 2; }

  /** { area: GeoJSON polygon, covers(mercX, mercY) } */
  snapshot() {
    const mask = this.#mask(), { x0, y0, cell, w, h } = this.grid, [ox, oy] = this.origin;
    const covers = (x, y) => { const i = Math.floor((x - ox - x0) / cell), j = Math.floor((y - oy - y0) / cell); return i >= 0 && j >= 0 && i < w && j < h && mask[j * w + i] === 1; };
    return { area: this.#polygon(mask), covers };
  }

  /** Up to n covered points: { lngLat, low } with the lowest model height there. */
  samples(n = 400) {
    const { x0, y0, cell, w, h } = this.grid, step = Math.max(1, Math.floor(Math.sqrt(w * h / (n * 4)))), out = [];
    for (let j = 0; j < h; j += step) for (let i = 0; i < w; i += step) {
      const low = this.low[j * w + i];
      if (low < Infinity) out.push({ lngLat: mercToLonLat(x0 + (i + 0.5) * cell + this.origin[0], y0 + (j + 0.5) * cell + this.origin[1]), low });
    }
    return out;
  }

  /** Height of the ground under the model: a low percentile of the covered cells, so a few isolated
   *  deep objects do not leave the whole model floating. */
  ground(percentile = 0.02) {
    const v = this.low.filter(Number.isFinite).sort();
    return v.length ? v[Math.floor((v.length - 1) * percentile)] : null;
  }

  /** GeoJSON MultiPolygon in degrees. */
  #polygon(m, maxPoints = 12000) {
    const { w, h, cell } = this.grid;
    const rings = trace(m, w, h), minArea = 4 * this.k * this.k / (cell * cell);
    let tol = 0.8, out, total;
    do {
      out = rings.map(r => simplify(r, tol)).filter(r => r.length > 3 && Math.abs(area(r)) > minArea);
      total = out.reduce((s, r) => s + r.length, 0); tol *= 1.8;
    } while (total > maxPoints && tol < 200);
    const outer = out.filter(r => area(r) > 0).map(r => ({ r, a: area(r), b: box(r), holes: [] })).sort((a, b) => a.a - b.a);
    for (const r of out) if (area(r) < 0) {
      const p = [r[0][0] + 1e-3, r[0][1] + 1e-3];
      outer.find(q => q.a > -area(r) && p[0] >= q.b[0] && p[0] <= q.b[2] && p[1] >= q.b[1] && p[1] <= q.b[3] && inside(p, q.r))?.holes.push(r);
    }
    const geo = r => r.map(([x, y]) => mercToLonLat(this.grid.x0 + x * cell + this.origin[0], this.grid.y0 + y * cell + this.origin[1]));
    return { type: 'MultiPolygon', coordinates: outer.map(q => [geo(q.r), ...q.holes.map(geo)]) };
  }
}

/** One-cell dilation (grow = 1) or erosion (grow = 0) with a 3x3 window, in two passes. */
function morph(m, w, h, grow) {
  const a = new Uint8Array(m.length), b = new Uint8Array(m.length);
  for (let j = 0; j < h; j++) for (let i = 0, n = j * w; i < w; i++, n++) {
    const l = i ? m[n - 1] : 0, r = i < w - 1 ? m[n + 1] : 0;
    a[n] = grow ? l | m[n] | r : l & m[n] & r;
  }
  for (let j = 0; j < h; j++) for (let i = 0, n = j * w; i < w; i++, n++) {
    const u = j ? a[n - w] : 0, d = j < h - 1 ? a[n + w] : 0;
    b[n] = grow ? u | a[n] | d : u & a[n] & d;
  }
  return b;
}

/** Borders of the filled cells as closed rings (outer rings counter-clockwise, holes clockwise). */
function trace(m, w, h) {
  const W = w + 1, next = new Map(), at = (i, j) => i >= 0 && j >= 0 && i < w && j < h ? m[j * w + i] : 0;
  const add = (a, b) => { const l = next.get(a); if (l) l.push(b); else next.set(a, [b]); };
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (m[j * w + i]) {
    const a = j * W + i;
    if (!at(i, j - 1)) add(a, a + 1);
    if (!at(i + 1, j)) add(a + 1, a + 1 + W);
    if (!at(i, j + 1)) add(a + 1 + W, a + W);
    if (!at(i - 1, j)) add(a + W, a);
  }
  const rings = [];
  for (const start of next.keys()) {
    while (next.get(start)?.length) {
      const ring = []; let cur = start, dir = 0;
      do {
        const l = next.get(cur);
        // where two cells touch by a corner keep to the same cell, so rings never cross
        const to = l.length > 1 && dir ? l.splice(Math.max(0, l.findIndex(t => t - cur === left(dir, W))), 1)[0] : l.pop();
        if (to - cur !== dir) ring.push([cur % W, Math.floor(cur / W)]);
        dir = to - cur; cur = to;
      } while (cur !== start);
      if (ring.length > 3) { ring.push([...ring[0]]); rings.push(ring); }
    }
  }
  return rings;
}
const left = (d, W) => d === 1 ? W : d === W ? -1 : d === -1 ? -W : 1;

function area(r) { let s = 0; for (let i = 1; i < r.length; i++) s += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return s / 2; }
function box(r) { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const [x, y] of r) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } return [a, b, c, d]; }
function inside([x, y], r) {
  let c = false;
  for (let i = 1; i < r.length; i++) { const [ax, ay] = r[i - 1], [bx, by] = r[i]; if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) c = !c; }
  return c;
}

/** Douglas-Peucker on a closed ring. */
function simplify(r, tol) {
  const keep = new Uint8Array(r.length); let far = 0, best = -1;
  for (let i = 1; i < r.length - 1; i++) { const d = (r[i][0] - r[0][0]) ** 2 + (r[i][1] - r[0][1]) ** 2; if (d > best) { best = d; far = i; } }
  keep[0] = keep[far] = keep[r.length - 1] = 1;
  const stack = [[0, far], [far, r.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(), [ax, ay] = r[a], dx = r[b][0] - ax, dy = r[b][1] - ay, len = Math.hypot(dx, dy) || 1;
    let m = -1, md = tol;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((r[i][0] - ax) * dy - (r[i][1] - ay) * dx) / len; if (d > md) { md = d; m = i; } }
    if (m > 0) { keep[m] = 1; stack.push([a, m], [m, b]); }
  }
  return r.filter((_, i) => keep[i]);
}
