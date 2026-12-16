// building-tiles.js · 3D buildings of the base map without the ones under the model.
// The provider merges thousands of buildings of equal height into one feature, so a MapLibre filter would hide
// whole blocks far away. Here the vector tile (MVT, protobuf) is rewritten building by building instead.
import { EARTH } from '../geo.js';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const HIDE_FROM = 0.15; // share of the building inside the footprint
const CACHE = 80;
const cache = new Map();
const done = new Map(); // tile -> version of the footprint it was made with
let template = null, covers = null, version = 0;

/** Registers the "buildings://" tiles in MapLibre. */
export function registerBuildings() {
  maplibregl.addProtocol('buildings', async (params, abort) => {
    const [, z, x, y] = /(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    const data = await original(+z, +x, +y, abort.signal);
    done.set(`${z}/${x}/${y}`, version);
    return { data: rewrite(data, +z, +x, +y, covers) };
  });
}
export const buildingTiles = ['buildings://{z}/{x}/{y}'];

/** test(mercX, mercY) says if a point is inside the model footprint; null shows every building. */
export function hideBuildings(map, test) {
  if (!test && !covers) return;
  covers = test; version++;
  refreshBuildings(map);
}

/** Reloads in place the tiles made with an older footprint. MapLibre 4.7 has no public call for this, and setTiles()
 *  empties the source, which makes the buildings blink. Also called when the map is idle, for tiles that were loading. */
export function refreshBuildings(map) {
  const source = map.style.sourceCaches.buildings;
  source._cache.reset();
  for (const id in source._tiles) {
    const { z, x, y } = source._tiles[id].tileID.canonical;
    if ((done.get(`${z}/${x}/${y}`) ?? version) !== version) source._reloadTile(id, 'expired');
  }
}

async function original(z, x, y, signal) {
  const key = `${z}/${x}/${y}`;
  let data = cache.get(key);
  if (!data) {
    template ??= fetch(TILEJSON).then(r => r.json()).then(j => j.tiles[0]).catch(e => { template = null; throw e; });
    const r = await fetch((await template).replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal });
    if (!r.ok) { if (r.status === 404) return new Uint8Array(); throw new Error(`HTTP ${r.status}`); }
    data = new Uint8Array(await r.arrayBuffer());
    if (cache.size >= CACHE) cache.delete(cache.keys().next().value);
  } else cache.delete(key);
  cache.set(key, data);
  return data;
}

// ---- protobuf ----
const pos = { at: 0 };
function varint(b) { // up to 53 bits, enough for lengths, tags and geometry
  let v = 0, m = 1, c;
  do { c = b[pos.at++]; v += (c & 127) * m; m *= 128; } while (c & 128);
  return v;
}
/** Calls fn(field, start, bodyStart, end) for every field of a message. */
function fields(b, from, to, fn) {
  let p = from;
  while (p < to) {
    pos.at = p; const tag = varint(b), wire = tag & 7; let body = pos.at, end;
    if (wire === 0) { varint(b); end = pos.at; } else if (wire === 2) { const n = varint(b); body = pos.at; end = body + n; } else if (wire === 1) end = body + 8; else if (wire === 5) end = body + 4; else throw new Error('Bad vector tile');
    fn(tag >>> 3, p, body, end); p = end;
  }
}
function putVarint(out, v) { while (v > 127) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); }
function message(field, parts) {
  const head = []; putVarint(head, field * 8 + 2); putVarint(head, parts.reduce((s, p) => s + p.length, 0));
  return [head, ...parts];
}

/** Keeps only the "building" layer and removes the buildings covered by the model. */
export function rewrite(b, z, x, y, test) {
  const parts = [], size = EARTH / 2 ** z, x0 = x * size - EARTH / 2, y0 = EARTH / 2 - y * size;
  fields(b, 0, b.length, (f, start, body, end) => {
    if (f !== 3) return;
    let name = '', extent = 4096;
    fields(b, body, end, (g, _s, o, e) => { if (g === 1) name = new TextDecoder().decode(b.subarray(o, e)); else if (g === 5) { pos.at = o; extent = varint(b); } });
    if (name !== 'building') return;
    if (!test) { parts.push(b.subarray(start, end)); return; }
    const layer = [], scale = size / extent;
    const inside = (u, v) => test(x0 + u * scale, y0 - v * scale);
    fields(b, body, end, (g, s, o, e) => {
      if (g !== 2) { layer.push(b.subarray(s, e)); return; }
      const feature = []; let changed = false, empty = false;
      fields(b, o, e, (h, s2, o2, e2) => {
        if (h !== 4) { feature.push(b.subarray(s2, e2)); return; }
        const kept = geometry(b, o2, e2, inside);
        if (!kept) feature.push(b.subarray(s2, e2)); else { changed = true; empty = !kept.length; feature.push(...message(4, [kept])); }
      });
      if (!changed) layer.push(b.subarray(s, e)); else if (!empty) layer.push(...message(2, feature));
    });
    parts.push(...message(3, layer));
  });
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

/** Re-encodes a polygon geometry without the hidden buildings. Returns null when nothing changes. */
function geometry(b, from, to, inside) {
  const groups = []; let cx = 0, cy = 0, ring = null;
  pos.at = from;
  while (pos.at < to) {
    const c = varint(b), cmd = c & 7, n = c >>> 3;
    if (cmd === 7) {
      let a = 0; for (let i = 0; i < ring.length; i++) { const p = ring[i], q = ring[(i + 1) % ring.length]; a += p[0] * q[1] - q[0] * p[1]; }
      if (a > 0 || !groups.length) groups.push([ring]); else groups.at(-1).push(ring); // positive = outer ring, negative = its holes
      continue;
    }
    if (cmd === 1) ring = [];
    for (let i = 0; i < n; i++) { const u = varint(b), v = varint(b); cx += (u >>> 1) ^ -(u & 1); cy += (v >>> 1) ^ -(v & 1); ring.push([cx, cy]); }
  }
  const keep = groups.filter(g => share(g[0], inside) < HIDE_FROM);
  if (keep.length === groups.length) return null;
  const out = []; let px = 0, py = 0;
  const zig = d => putVarint(out, d < 0 ? -d * 2 - 1 : d * 2);
  for (const r of keep.flat()) {
    r.forEach(([u, v], i) => {
      if (i === 0) putVarint(out, 9); else if (i === 1) putVarint(out, (r.length - 1) * 8 + 2);
      zig(u - px); zig(v - py); px = u; py = v;
    });
    putVarint(out, 15);
  }
  return out;
}

/** Part of a building (0 to 1) inside the model footprint, sampled on a small grid. */
function share(r, inside) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of r) { if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; }
  const N = 10; let n = 0, k = 0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = a + (c - a) * (i + 0.5) / N, y = b + (d - b) * (j + 0.5) / N; let hit = false;
    for (let p = 0, q = r.length - 1; p < r.length; q = p++) { const [ax, ay] = r[p], [bx, by] = r[q]; if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) hit = !hit; }
    if (hit) { n++; if (inside(x, y)) k++; }
  }
  return n ? k / n : r.filter(p => inside(...p)).length / r.length;
}
