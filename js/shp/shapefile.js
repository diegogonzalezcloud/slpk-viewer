// shapefile.js · reads ESRI shapefiles (.shp + .dbf + .prj + .cpg) as GeoJSON in degrees. Heights (Z) and measures (M) are
// ignored. Attributes are not copied to the map: they are read from the .dbf when an object is clicked.
import { resolveCrs } from '../geo.js';

const fail = (code, more) => { throw Object.assign(new Error(code), { code, ...more }); };
const KIND = { 1: 'point', 3: 'line', 5: 'polygon', 8: 'point' }; // plus 10 with Z, plus 20 with M

/**
 * files: { shp, dbf, prj, cpg } as ArrayBuffers (only shp is required). epsg: code given by the user when there is no .prj.
 * Returns { kind, features, fields, bounds, crs, guessed, attributes(i) }.
 */
export async function readShapefile(files, { epsg = 0, onProgress } = {}) {
  const buf = files.shp, d = new DataView(buf);
  if (buf.byteLength < 100 || d.getInt32(0) !== 9994) fail('SHP_BAD');
  const type = d.getInt32(32, true), kind = KIND[type % 10];
  if (type === 31) fail('SHP_MULTIPATCH');
  if (!kind || type > 28) fail('SHP_BAD');

  const box = [36, 44, 52, 60].map(o => d.getFloat64(o, true)); let crs, guessed = false;
  if (epsg) crs = await resolveCrs({ wkid: epsg });
  else if (files.prj) crs = await crsFromWkt(new TextDecoder().decode(files.prj));
  else if (box.every(Number.isFinite) && Math.abs(box[0]) <= 180 && Math.abs(box[2]) <= 180 && Math.abs(box[1]) <= 90 && Math.abs(box[3]) <= 90) { crs = await resolveCrs({ wkid: 4326 }); guessed = true; }
  else fail('SHP_NO_PRJ');

  const bounds = [Infinity, Infinity, -Infinity, -Infinity], features = [];
  const point = o => {
    const x = d.getFloat64(o, true), y = d.getFloat64(o + 8, true);
    if (!(Math.abs(x) < 1e30 && Math.abs(y) < 1e30)) return null; // "no data" value
    const p = crs.toLonLat(x, y);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    if (p[0] < bounds[0]) bounds[0] = p[0]; if (p[1] < bounds[1]) bounds[1] = p[1]; if (p[0] > bounds[2]) bounds[2] = p[0]; if (p[1] > bounds[3]) bounds[3] = p[1];
    return p;
  };
  let pause = performance.now();
  for (let o = 100, id = 0; o + 12 <= buf.byteLength; id++) {
    const length = d.getInt32(o + 4) * 2, at = o + 8, end = at + length;
    if (length < 4 || end > buf.byteLength) { if (id) break; fail('SHP_BAD'); } // cut file: keeps what could be read
    const geometry = shape(d, at, end, point);
    if (geometry) features.push({ type: 'Feature', id, properties: {}, geometry });
    o = end;
    if (performance.now() - pause > 60) { onProgress?.(o / buf.byteLength); await new Promise(r => setTimeout(r)); pause = performance.now(); }
  }
  if (!features.length) fail('SHP_EMPTY');
  const table = files.dbf ? new Dbf(files.dbf, files.cpg) : null;
  return { kind, features, fields: table?.fields || [], bounds, crs, guessed, noTable: !table, attributes: i => table ? table.row(i) : [] };
}

function shape(d, at, end, point) {
  const type = d.getInt32(at, true) % 10, inside = n => { if (at + n > end) fail('SHP_BAD'); };
  if (type === 0) return null;
  if (type === 1) { inside(20); const p = point(at + 4); return p && { type: 'Point', coordinates: p }; }
  if (type === 8) {
    inside(40); const n = d.getInt32(at + 36, true); inside(40 + n * 16);
    const list = []; for (let i = 0; i < n; i++) { const p = point(at + 40 + i * 16); if (p) list.push(p); }
    return list.length ? { type: 'MultiPoint', coordinates: list } : null;
  }
  if (type !== 3 && type !== 5) return null;
  inside(44);
  const parts = d.getInt32(at + 36, true), n = d.getInt32(at + 40, true), first = at + 44 + parts * 4, lines = [];
  if (parts < 0 || n < 0) fail('SHP_BAD');
  inside(44 + parts * 4 + n * 16);
  for (let k = 0; k < parts; k++) {
    const a = d.getInt32(at + 44 + k * 4, true), b = k + 1 < parts ? d.getInt32(at + 48 + k * 4, true) : n, line = [];
    if (a < 0 || b > n) fail('SHP_BAD');
    for (let i = a; i < b; i++) { const p = point(first + i * 16); if (p) line.push(p); }
    if (line.length >= (type === 5 ? 4 : 2)) lines.push(line);
  }
  if (!lines.length) return null;
  if (type === 3) return lines.length === 1 ? { type: 'LineString', coordinates: lines[0] } : { type: 'MultiLineString', coordinates: lines };
  return polygons(lines);
}

/** Outer rings are clockwise and holes counter-clockwise; each hole goes to the smallest ring around it. */
function polygons(rings) {
  if (rings.length === 1) return { type: 'Polygon', coordinates: rings };
  const all = rings.map(r => ({ r, a: area(r), b: box(r) })), outer = all.filter(q => q.a <= 0).map(q => ({ ...q, holes: [] })).sort((p, q) => q.a - p.a);
  for (const h of all) if (h.a > 0) {
    const [x, y] = h.r[0], home = outer.find(q => -q.a >= h.a && x >= q.b[0] && x <= q.b[2] && y >= q.b[1] && y <= q.b[3] && within(h.r, q.r));
    if (home) home.holes.push(h.r); else outer.push({ r: h.r, a: -h.a, b: h.b, holes: [] }); // ring drawn the wrong way round
  }
  return { type: 'MultiPolygon', coordinates: outer.map(q => [q.r, ...q.holes]) };
}
const area = r => { let s = 0; for (let i = 1; i < r.length; i++) s += (r[i - 1][0] - r[0][0]) * (r[i][1] - r[0][1]) - (r[i][0] - r[0][0]) * (r[i - 1][1] - r[0][1]); return s / 2; };
const box = r => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, y] of r) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; } return b; };
function within(hole, ring) { // a hole may touch the ring at some points, so the first point that is clearly in or out decides
  for (const [x, y] of hole) {
    let c = false, edge = false;
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
      if ((ax === x && ay === y) || (bx === x && by === y)) { edge = true; break; }
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) c = !c;
    }
    if (!edge) return c;
  }
  return true;
}

// ---- coordinate system ----
/** .prj files rarely carry the EPSG code. The usual names are recognised, because the full definition is more exact
 *  (an ED50 .prj does not say how to convert to WGS84: more than 100 m of error). Others use the .prj as it is. */
async function crsFromWkt(wkt) {
  const name = /^\s*\w+\s*\[\s*"([^"]+)"/.exec(wkt)?.[1] || '', n = name.replace(/[\s/_-]+/g, ' '), geographic = /^\s*GEO/i.test(wkt);
  let code = +(/(?:AUTHORITY|ID)\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*$/i.exec(wkt)?.[1] || 0), m;
  if (!code) {
    if (geographic) code = /european (datum )?1950|ED50/i.test(n) ? 4230 : /WGS.?(19)?84|ETRS.?(19)?89|North American 1983|NAD83/i.test(n) ? 4326 : 0;
    else if ((m = /^(ETRS ?(?:19)?89|WGS ?(?:19)?84|ED ?(?:19)?50|European Datum 1950)(?: ETRS)? UTM zone (\d+) ?([NS])/i.exec(n))) code = (/^ETRS/i.test(m[1]) ? 25800 : /^W/i.test(m[1]) ? (m[3].toUpperCase() === 'S' ? 32700 : 32600) : 23000) + +m[2];
    else if (/web mercator|pseudo mercator/i.test(n)) code = 3857;
    else if (/british national grid/i.test(n)) code = 27700;
  }
  const crs = await resolveCrs({ wkid: code, wkt });
  crs.label = crs.code ? 'EPSG:' + crs.code : name.replace(/_/g, ' ');
  return crs;
}

// ---- attributes ----
const CODEPAGES = { 0x03: 'windows-1252', 0x57: 'windows-1252', 0x58: 'windows-1252', 0xc8: 'windows-1250', 0xc9: 'windows-1251', 0xca: 'windows-1254', 0xcb: 'windows-1253' };

class Dbf {
  constructor(buffer, cpg) {
    const d = this.view = new DataView(buffer);
    if (buffer.byteLength < 33) fail('SHP_BAD');
    this.count = d.getUint32(4, true); this.start = d.getUint16(8, true); this.size = d.getUint16(10, true);
    this.decoder = decoder(cpg ? new TextDecoder().decode(cpg).trim() : '', d.getUint8(29), buffer);
    this.fields = []; let at = 1;
    for (let o = 32; o + 32 <= this.start && d.getUint8(o) !== 0x0d; o += 32) {
      const raw = new Uint8Array(buffer, o, 11), end = raw.indexOf(0), name = this.decoder.decode(raw.subarray(0, end < 0 ? 11 : end)).trim(), type = String.fromCharCode(d.getUint8(o + 11));
      const wide = type === 'C' ? d.getUint8(o + 17) * 256 : 0, size = d.getUint8(o + 16) + wide; // some programs write long texts this way
      this.fields.push({ name, alias: name, type, size, at, decimals: wide ? 0 : d.getUint8(o + 17) }); at += size;
    }
  }
  row(i) {
    const start = this.start + i * this.size;
    if (i >= this.count || start + this.size > this.view.byteLength) return [];
    return this.fields.map(f => ({ name: f.name, alias: f.alias, type: f.type === 'N' && !f.decimals ? 'Integer' : f.type, value: this.#value(f, start + f.at) }));
  }
  #value(f, at) {
    if (f.type === 'I' && f.size === 4) return this.view.getInt32(at, true);
    if ((f.type === 'O' || f.type === 'B') && f.size === 8) return this.view.getFloat64(at, true);
    const s = this.decoder.decode(new Uint8Array(this.view.buffer, at, f.size)).replace(/\0.*$/s, '').trim();
    if (f.type === 'N' || f.type === 'F') return s === '' || /^\*+$/.test(s) || !Number.isFinite(+s) ? null : +s;
    if (f.type === 'D') return /^\d{8}$/.test(s) && +s ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null;
    if (f.type === 'L') return /[YySsTt]/.test(s) ? '✓' : /[NnFf]/.test(s) ? '✗' : null;
    return s;
  }
}

/** The .cpg file, then the mark in the .dbf, then a guess: UTF-8 if the text is valid, otherwise Western European. */
function decoder(cpg, mark, buffer) {
  const n = cpg.replace(/^(ansi|cp|oem)\s*/i, '');
  for (const label of [cpg, /^(88591|8859-?1|28591)$/.test(n) ? 'iso-8859-1' : /^125\d$/.test(n) ? 'windows-' + n : /^65001$/.test(n) ? 'utf-8' : null, CODEPAGES[mark]]) {
    if (label) try { return new TextDecoder(label); } catch { /* unknown name */ }
  }
  try { new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, 32, Math.min(buffer.byteLength - 32, 4e6)), { stream: true }); return new TextDecoder(); }
  catch { return new TextDecoder('windows-1252'); }
}

// ---- exported pages ----
/** GeoJSON with only the allowed attributes. layer: what readShapefile returns. */
export function toGeoJson(layer, exclude) {
  const round = c => typeof c[0] === 'number' ? [+c[0].toFixed(8), +c[1].toFixed(8)] : c.map(round);
  return { type: 'FeatureCollection', kind: layer.kind, fields: layer.fields.filter(f => !exclude.has(f.name)).map(f => ({ name: f.name, alias: f.alias })),
    features: layer.features.map(f => ({ type: 'Feature', properties: Object.fromEntries(layer.attributes(f.id).filter(a => !exclude.has(a.name)).map(a => [a.name, a.value])), geometry: { type: f.geometry.type, coordinates: round(f.geometry.coordinates) } })) };
}
export function fromGeoJson(json) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity], rows = json.features.map(f => f.properties);
  const grow = c => { if (typeof c[0] === 'number') { bounds[0] = Math.min(bounds[0], c[0]); bounds[1] = Math.min(bounds[1], c[1]); bounds[2] = Math.max(bounds[2], c[0]); bounds[3] = Math.max(bounds[3], c[1]); } else c.forEach(grow); };
  const features = json.features.map((f, id) => { grow(f.geometry.coordinates); return { type: 'Feature', id, properties: {}, geometry: f.geometry }; });
  return { kind: json.kind, features, fields: json.fields, bounds, attributes: i => json.fields.map(f => ({ ...f, type: Number.isInteger(rows[i][f.name]) ? 'Integer' : '', value: rows[i][f.name] })) };
}
