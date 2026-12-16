// decode.js · Web Worker (classic script). Turns one I3S geometry buffer into GPU-ready arrays and
// draws its plan projection into a patch of the footprint grid.
/* global proj4 */
if (typeof proj4 === 'undefined' && typeof importScripts === 'function') importScripts('../../vendor/misc/proj4.js');

const SIZE = { UInt8: 1, Int8: 1, UInt16: 2, Int16: 2, UInt32: 4, Int32: 4, Float32: 4, Float64: 8, UInt64: 8, Int64: 8 };
const R = 6378137, RAD = Math.PI / 180, LIMIT = 1.5 * 2 ** 30;
const converters = new Map();

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, 2);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  const reader = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > LIMIT) { reader.cancel(); throw new Error('Geometry too large'); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

function converter(crs) {
  if (crs.kind === 'merc') return null;
  const geo = (lon, lat, out) => { out[0] = lon * RAD * R; out[1] = Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) * R; };
  if (crs.kind === 'geo') return geo;
  if (!converters.has(crs.def)) converters.set(crs.def, proj4(crs.def, '+proj=longlat +datum=WGS84 +no_defs'));
  const c = converters.get(crs.def), p = [0, 0];
  return (x, y, out) => { p[0] = x; p[1] = y; const q = c.forward(p); geo(q[0], q[1], out); };
}

async function decode(job) {
  const buf = await gunzip(job.buffer), view = new DataView(buf);
  // Header: vertexCount and featureCount, UInt32 (2 x 4 bytes) or UInt64
  const h64 = job.headerTypes.map(t => SIZE[t] || 4);
  const vertexCount = view.getUint32(0, true);
  const featureCount = job.headerTypes.length > 1 ? view.getUint32(h64[0], true) : 0;
  let o = job.offset;
  const at = {};
  for (const a of job.attributes) {
    const n = a.key === 'featureId' || a.key === 'faceRange' ? featureCount : vertexCount;
    at[a.key] = { ...a, o, n };
    o += n * a.component * (SIZE[a.type] || 4);
  }
  if (o > buf.byteLength) throw new Error('Geometry buffer is shorter than declared');
  if (!at.position || vertexCount % 3) throw new Error('Unsupported geometry');

  // Positions -> local Web Mercator metres, relative to the node centre. Heights are stretched by k (1/cos lat)
  // so the three axes share one scale and the model is not deformed.
  const [cx, cy, cz] = job.center, [ox, oy] = job.origin, [lx, ly, lz] = job.localCenter, { k, unit } = job;
  const src = new Float32Array(buf.slice(at.position.o, at.position.o + vertexCount * 12));
  const pos = new Float32Array(vertexCount * 3), conv = converter(job.crs), q = [0, 0];
  const dx = cx - ox - lx, dy = cy - oy - ly, dz = cz * unit * k - lz;
  for (let i = 0; i < src.length; i += 3) {
    if (conv) { conv(cx + src[i], cy + src[i + 1], q); pos[i] = q[0] - ox - lx; pos[i + 1] = q[1] - oy - ly; }
    else { pos[i] = src[i] + dx; pos[i + 1] = src[i + 1] + dy; }
    pos[i + 2] = src[i + 2] * unit * k + dz;
  }

  let normal = null;
  if (at.normal && job.useNormals) {
    const n = new Float32Array(buf.slice(at.normal.o, at.normal.o + vertexCount * 12));
    normal = new Int8Array(vertexCount * 4);
    let any = false;
    for (let i = 0, j = 0; i < n.length; i += 3, j += 4) {
      normal[j] = n[i] * 127; normal[j + 1] = n[i + 1] * 127; normal[j + 2] = n[i + 2] * 127;
      any ||= n[i] !== 0 || n[i + 1] !== 0 || n[i + 2] !== 0;
    }
    if (!any) normal = null;
  }
  let color = null, translucent = false;
  if (at.color && at.color.component === 4 && job.useColors) {
    color = new Uint8Array(buf.slice(at.color.o, at.color.o + vertexCount * 4));
    let white = true, black = true; // Esri tools write plain black when the colour is not stored in the geometry
    for (let i = 0; i < color.length; i += 4) {
      if (color[i + 3] < 250) translucent = true;
      if (black && (color[i] || color[i + 1] || color[i + 2])) black = false;
      if (white && (color[i] < 255 || color[i + 1] < 255 || color[i + 2] < 255 || color[i + 3] < 255)) white = false;
    }
    if (white || (black && !translucent)) color = null;
  }
  const uv = at.uv0 && job.textured ? new Float32Array(buf.slice(at.uv0.o, at.uv0.o + vertexCount * 8)) : null;
  const region = uv && at.uvRegion ? new Uint16Array(buf.slice(at.uvRegion.o, at.uvRegion.o + vertexCount * 8)) : null;

  // Feature index per vertex, for picking and highlighting
  let feature = null;
  if (at.faceRange && featureCount) {
    feature = new Float32Array(vertexCount).fill(-1);
    for (let f = 0, p = at.faceRange.o; f < featureCount; f++, p += 8) {
      const a = view.getUint32(p, true) * 3, b = (view.getUint32(p + 4, true) + 1) * 3;
      if (a < b && b <= vertexCount) feature.fill(f, a, b);
    }
  }
  const patch = job.grid ? rasterize(pos, job.localCenter, job.grid, k) : null;
  return { vertexCount, featureCount, position: pos, normal, color, uv, region, feature, translucent, patch };
}

/** Marks the grid cells covered by the triangles seen from above, with the lowest height in each cell. */
function rasterize(pos, c, g, k) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const bx = c[0] - g.x0, by = c[1] - g.y0, s = 1 / g.cell, clamp = (v, m) => Math.max(0, Math.min(m, v));
  const i0 = clamp(Math.floor((x0 + bx) * s), g.w - 1), j0 = clamp(Math.floor((y0 + by) * s), g.h - 1);
  const i1 = clamp(Math.floor((x1 + bx) * s), g.w - 1), j1 = clamp(Math.floor((y1 + by) * s), g.h - 1);
  if (!(x1 >= x0)) return null;
  const w = i1 - i0 + 1, h = j1 - j0 + 1, low = new Float32Array(w * h).fill(Infinity);
  const put = (i, j, z) => { if (i >= 0 && j >= 0 && i < w && j < h) { const n = j * w + i; if (z < low[n]) low[n] = z; } };
  const edge = (ax, ay, qx, qy, z) => {
    const n = Math.min(8192, Math.ceil(Math.max(Math.abs(qx - ax), Math.abs(qy - ay)) * 2)) || 1;
    for (let t = 0; t <= n; t++) put(Math.floor(ax + (qx - ax) * t / n), Math.floor(ay + (qy - ay) * t / n), z);
  };
  for (let i = 0; i < pos.length; i += 9) {
    const ax = (pos[i] + bx) * s - i0, ay = (pos[i + 1] + by) * s - j0, px = (pos[i + 3] + bx) * s - i0, py = (pos[i + 4] + by) * s - j0, qx = (pos[i + 6] + bx) * s - i0, qy = (pos[i + 7] + by) * s - j0;
    const z = (Math.min(pos[i + 2], pos[i + 5], pos[i + 8]) + c[2]) / k;
    if (!Number.isFinite(ax + ay + px + py + qx + qy + z)) continue;
    const a = Math.floor(Math.min(ax, px, qx)), b = Math.floor(Math.max(ax, px, qx)), d = Math.floor(Math.min(ay, py, qy)), e = Math.floor(Math.max(ay, py, qy));
    if (a === b && d === e) { put(a, d, z); continue; }
    edge(ax, ay, px, py, z); edge(px, py, qx, qy, z); edge(qx, qy, ax, ay, z);
    const area = (px - ax) * (qy - ay) - (py - ay) * (qx - ax);
    if (Math.abs(area) < 0.5) continue;
    for (let y = Math.max(0, d); y <= Math.min(h - 1, e); y++) { // scanline
      const yc = y + 0.5; let l = Infinity, r = -Infinity;
      for (const [ux, uy, vx, vy] of [[ax, ay, px, py], [px, py, qx, qy], [qx, qy, ax, ay]]) {
        if ((uy <= yc) === (vy <= yc)) continue;
        const x = ux + (yc - uy) * (vx - ux) / (vy - uy);
        if (x < l) l = x; if (x > r) r = x;
      }
      for (let x = Math.max(0, Math.ceil(l - 0.5)), m = Math.min(w - 1, Math.floor(r - 0.5)); x <= m; x++) put(x, y, z);
    }
  }
  return { i0, j0, w, h, low };
}

self.onmessage = async ({ data }) => {
  try {
    const r = await decode(data), list = [r.position, r.normal, r.color, r.uv, r.region, r.feature, r.patch?.low].filter(Boolean).map(a => a.buffer);
    self.postMessage({ id: data.id, ...r }, list);
  } catch (e) { self.postMessage({ id: data.id, error: String(e?.message || e) }); }
};
