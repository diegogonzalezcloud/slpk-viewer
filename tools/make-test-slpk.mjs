// make-test-slpk.mjs · builds test packages from samples/madrid-sample.slpk:  node tools/make-test-slpk.mjs [outDir]
//   utm       same model in EPSG:25830
//   legacy    I3S 1.6 structure (3dNodeIndexDocument, no node pages)
//   building  building scene layer with two sublayers
//   onenode   one huge node: the model repeated 5 x 5 (19 500 objects, 5.4 M vertices)
//   tiles     625 nodes with a simple level of detail (25 x 25 copies)
//   huge      (only with --huge) the model after 4.3 GB of padding, to test ZIP64
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), outDir = path.resolve(args.find(a => !a.startsWith('--')) || path.join(root, 'testdata/generated'));
fs.mkdirSync(outDir, { recursive: true });
const sandbox = { self: {}, window: {} }; sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, 'vendor/misc/proj4.js'), 'utf8'), sandbox);
const proj4 = sandbox.proj4 || sandbox.self.proj4 || sandbox.window.proj4;

// ---- ZIP (stored entries) ----
function readZip(file) {
  const b = fs.readFileSync(file), out = new Map(); let p = b.length - 22;
  while (b.readUInt32LE(p) !== 0x06054b50) p--;
  let o = b.readUInt32LE(p + 16);
  for (let i = b.readUInt16LE(p + 10); i > 0; i--) {
    const n = b.readUInt16LE(o + 28), at = b.readUInt32LE(o + 42), size = b.readUInt32LE(o + 20), name = b.toString('utf8', o + 46, o + 46 + n);
    const s = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
    out.set(name, zlib.gunzipSync(b[s] === 0x1f ? b.subarray(s, s + size) : zlib.gzipSync(b.subarray(s, s + size)))); o += 46 + n + b.readUInt16LE(o + 30) + b.readUInt16LE(o + 32);
  }
  return out;
}
class ZipWriter {
  constructor(name) { this.file = path.join(outDir, name); this.fd = fs.openSync(this.file, 'w'); this.at = 0; this.dir = []; this.count = 0; }
  write(b) { fs.writeSync(this.fd, b); this.at += b.length; }
  add(name, data) {
    const z = zlib.gzipSync(data, { level: 1 }), n = Buffer.from(name), h = Buffer.alloc(30), at = this.at, crc = zlib.crc32(z);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(45, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(z.length, 22); h.writeUInt16LE(n.length, 26);
    this.write(h); this.write(n); this.write(z);
    const big = at >= 0xffffffff, c = Buffer.alloc(46), x = Buffer.alloc(big ? 12 : 0);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(45, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(z.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt16LE(x.length, 30); c.writeUInt32LE(big ? 0xffffffff : at, 42);
    if (big) { x.writeUInt16LE(1, 0); x.writeUInt16LE(8, 2); x.writeBigUInt64LE(BigInt(at), 4); }
    this.dir.push(c, n, x); this.count++;
  }
  json(name, o) { this.add(name + '.json.gz', Buffer.from(JSON.stringify(o))); }
  close() {
    const d = Buffer.concat(this.dir), at = this.at; this.write(d);
    const big = at >= 0xffffffff || this.count >= 0xffff;
    if (big) {
      const e = Buffer.alloc(56), l = Buffer.alloc(20), p = this.at;
      e.writeUInt32LE(0x06064b50, 0); e.writeBigUInt64LE(44n, 4); e.writeUInt16LE(45, 12); e.writeUInt16LE(45, 14); e.writeBigUInt64LE(BigInt(this.count), 24); e.writeBigUInt64LE(BigInt(this.count), 32); e.writeBigUInt64LE(BigInt(d.length), 40); e.writeBigUInt64LE(BigInt(at), 48);
      l.writeUInt32LE(0x07064b50, 0); l.writeBigUInt64LE(BigInt(p), 8); l.writeUInt32LE(1, 16); this.write(e); this.write(l);
    }
    const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Math.min(this.count, 0xffff), 8); e.writeUInt16LE(Math.min(this.count, 0xffff), 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(big ? 0xffffffff : at, 16);
    this.write(e); fs.closeSync(this.fd); console.log(path.basename(this.file), (this.at / 1e6).toFixed(1) + ' MB');
  }
}

// ---- source model ----
const src = readZip(path.join(root, 'samples/madrid-sample.slpk'));
const json = n => JSON.parse(src.get(n + '.json.gz').toString());
const layer = json('3dSceneLayer'), node = json('nodepages/0').nodes[0], geom = src.get('nodes/0/geometries/0.bin.gz');
const V = geom.readUInt32LE(0), F = geom.readUInt32LE(4), C = node.obb.center, H = node.obb.halfSize;
const oN = 8 + V * 12, oC = oN + V * 12, oI = oC + V * 4, oR = oI + F * 8;
const attributes = [...src.keys()].filter(k => k.startsWith('nodes/0/attributes/')), clone = o => JSON.parse(JSON.stringify(o));
const setExtent = (l, a) => { if (l.fullExtent) Object.assign(l.fullExtent, { xmin: a[0], ymin: a[1], xmax: a[2], ymax: a[3] }); if (l.store?.extent) l.store.extent = a; };
const copyAttributes = (z, from, to) => { for (const a of attributes) z.add(a.replace('nodes/0/', to), src.get(a)); };

{ // utm
  const utm = '+proj=utm +zone=30 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs', merc = '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs';
  const conv = proj4(merc, utm), c = conv.forward([C[0], C[1]]), g = Buffer.from(geom);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < V; i++) {
    const o = 8 + i * 12, p = conv.forward([C[0] + geom.readFloatLE(o), C[1] + geom.readFloatLE(o + 4)]), x = p[0] - c[0], y = p[1] - c[1];
    g.writeFloatLE(x, o); g.writeFloatLE(y, o + 4); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const l = clone(layer), n = clone(node), sr = { wkid: 25830, latestWkid: 25830 }, uri = 'http://www.opengis.net/def/crs/EPSG/0/25830';
  l.spatialReference = sr; if (l.fullExtent) l.fullExtent.spatialReference = sr; l.store.indexCRS = l.store.vertexCRS = uri; setExtent(l, [c[0] + x0, c[1] + y0, c[0] + x1, c[1] + y1]);
  n.obb = { ...n.obb, center: [c[0], c[1], C[2]], halfSize: [Math.max(x1, -x0), Math.max(y1, -y0), H[2]] };
  const z = new ZipWriter('utm_25830.slpk'); z.json('3dSceneLayer', l); z.json('nodepages/0', { nodes: [n] }); z.add('nodes/0/geometries/0.bin.gz', g); copyAttributes(z, 0, 'nodes/0/'); z.close();
}
{ // legacy
  const l = clone(layer); delete l.nodePages; delete l.geometryDefinitions; delete l.materialDefinitions; l.version = '1.6'; l.store.version = '1.6'; l.store.rootNode = './nodes/root';
  const mbs = [...C, Math.hypot(...H)], z = new ZipWriter('legacy_16.slpk');
  z.json('3dSceneLayer', l);
  z.json('nodes/root/3dNodeIndexDocument', { id: 'root', level: 0, mbs, lodSelection: [{ metricType: 'maxScreenThresholdSQ', maxError: 0 }], children: [{ id: '0', href: '../0', mbs }] });
  z.json('nodes/0/3dNodeIndexDocument', { id: '0', level: 1, mbs, lodSelection: [{ metricType: 'maxScreenThresholdSQ', maxError: 0 }], geometryData: [{ href: './geometries/0' }], attributeData: attributes.map(a => ({ href: './' + a.split('/').slice(2, 5).join('/') })), featureData: [], children: [] });
  z.add('nodes/0/geometries/0.bin.gz', geom); copyAttributes(z, 0, 'nodes/0/'); z.close();
}
{ // building
  const z = new ZipWriter('building.slpk'), subs = [{ id: 1, name: 'Walls', alias: 'Walls', layerType: '3DObject', visibility: true }, { id: 2, name: 'Copy', alias: 'Copy (off)', layerType: '3DObject', visibility: false }];
  z.json('3dSceneLayer', { id: 0, version: '1.7', name: 'Building', layerType: 'Building', spatialReference: layer.spatialReference, fullExtent: layer.fullExtent, sublayers: [{ id: 0, name: 'Full Model', layerType: 'group', visibility: true, sublayers: subs }] });
  for (const s of subs) { z.json(`sublayers/${s.id}/3dSceneLayer`, { ...layer, id: s.id, name: s.name }); z.json(`sublayers/${s.id}/nodepages/0`, { nodes: [node] }); z.add(`sublayers/${s.id}/nodes/0/geometries/0.bin.gz`, geom); copyAttributes(z, 0, `sublayers/${s.id}/nodes/0/`); }
  z.close();
}
const W = 2 * H[0] + 20, D = 2 * H[1] + 20;
{ // onenode
  const N = 5, K = N * N, g = Buffer.alloc(8 + K * (V * 28 + F * 16)), pN = 8 + K * V * 12, pC = pN + K * V * 12, pI = pC + K * V * 4, pR = pI + K * F * 8;
  g.writeUInt32LE(K * V, 0); g.writeUInt32LE(K * F, 4);
  for (let k = 0; k < K; k++) {
    const dx = (k % N - 2) * W, dy = (Math.floor(k / N) - 2) * D;
    for (let i = 0; i < V; i++) { const a = 8 + i * 12, b = 8 + (k * V + i) * 12; g.writeFloatLE(geom.readFloatLE(a) + dx, b); g.writeFloatLE(geom.readFloatLE(a + 4) + dy, b + 4); g.writeFloatLE(geom.readFloatLE(a + 8), b + 8); }
    geom.copy(g, pN + k * V * 12, oN, oC); geom.copy(g, pC + k * V * 4, oC, oI);
    for (let f = 0; f < F; f++) { g.writeUInt32LE(k * F + f, pI + (k * F + f) * 8); g.writeUInt32LE(geom.readUInt32LE(oR + f * 8) + k * V / 3, pR + (k * F + f) * 8); g.writeUInt32LE(geom.readUInt32LE(oR + f * 8 + 4) + k * V / 3, pR + (k * F + f) * 8 + 4); }
  }
  const l = clone(layer), n = clone(node); setExtent(l, [C[0] - 2.5 * W, C[1] - 2.5 * D, C[0] + 2.5 * W, C[1] + 2.5 * D]);
  n.obb.halfSize = [2.5 * W, 2.5 * D, H[2]]; n.mesh.geometry.vertexCount = K * V; n.mesh.geometry.featureCount = K * F;
  const z = new ZipWriter('heavy_onenode.slpk'); z.json('3dSceneLayer', l); z.json('nodepages/0', { nodes: [n] }); z.add('nodes/0/geometries/0.bin.gz', g);
  for (const a of attributes) { // repeat the values
    const b = src.get(a), info = layer.attributeStorageInfo.find(s => a.includes(`/${s.key}/`));
    const body = info.attributeValues.valueType === 'String' ? (() => { const h = Buffer.alloc(8); h.writeUInt32LE(K * F, 0); h.writeUInt32LE(K * b.readUInt32LE(4), 4); return [h, ...Array(K).fill(b.subarray(8, 8 + F * 4)), ...Array(K).fill(b.subarray(8 + F * 4))]; })() : (() => { const h = Buffer.alloc(4 + K * F * 4); h.writeUInt32LE(K * F, 0); for (let i = 0; i < K * F; i++) h.writeUInt32LE(i + 1, 4 + i * 4); return [h]; })();
    z.add(a, Buffer.concat(body));
  }
  z.close();
}
{ // tiles: root -> 25 groups (one coarse copy each) -> 25 tiles
  const N = 25, nodes = [{ index: 0, obb: { center: C, halfSize: [N / 2 * W, N / 2 * D, H[2]], quaternion: [0, 0, 0, 1] }, children: [] }], l = clone(layer), z = new ZipWriter('heavy_tiles.slpk');
  setExtent(l, [C[0] - N / 2 * W, C[1] - N / 2 * D, C[0] + N / 2 * W, C[1] + N / 2 * D]);
  for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 5; gx++) {
    const group = { index: nodes.length, parentIndex: 0, obb: { center: [C[0] + (gx - 2) * 5 * W, C[1] + (gy - 2) * 5 * D, C[2]], halfSize: [2.5 * W, 2.5 * D, H[2]], quaternion: [0, 0, 0, 1] }, children: [] };
    nodes.push(group); nodes[0].children.push(group.index);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      const n = clone(node); Object.assign(n, { index: nodes.length, parentIndex: group.index }); n.obb.center = [group.obb.center[0] + (x - 2) * W, group.obb.center[1] + (y - 2) * D, C[2]];
      for (const k of ['geometry', 'attribute', 'material']) if (n.mesh[k]) n.mesh[k].resource = n.index;
      nodes.push(n); group.children.push(n.index); z.add(`nodes/${n.index}/geometries/0.bin.gz`, geom); copyAttributes(z, 0, `nodes/${n.index}/`);
    }
  }
  z.json('3dSceneLayer', l); for (let p = 0; p * 64 < nodes.length; p++) z.json(`nodepages/${p}`, { nodes: nodes.slice(p * 64, p * 64 + 64) });
  z.close();
}
if (args.includes('--huge')) {
  const z = new ZipWriter('huge_zip64.slpk'); fs.ftruncateSync(z.fd, 4.3e9);
  fs.closeSync(z.fd); z.fd = fs.openSync(z.file, 'r+'); z.at = 4.3e9; z.write = b => { fs.writeSync(z.fd, b, 0, b.length, z.at); z.at += b.length; };
  for (const [k, v] of src) z.add(k, v);
  z.close();
}
