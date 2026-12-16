// repack.js · makes a smaller SLPK with only what the viewer needs. Works with lists of what is allowed, not of what
// is forbidden: excluded attributes, statistics, descriptions and unknown files are never copied.
import { inflate, isGzip } from '../slpk/archive.js';
import { ZipBuilder, crc32 } from './zip.js';

const LAYER_KEYS = ['id', 'version', 'name', 'alias', 'layerType', 'spatialReference', 'heightModelInfo', 'ZFactor', 'fullExtent', 'store', 'nodePages', 'materialDefinitions', 'textureSetDefinitions', 'geometryDefinitions', 'cachedDrawingInfo'];
const SUBLAYER_KEYS = ['id', 'name', 'alias', 'layerType', 'visibility'];
const NODE_KEYS = ['id', 'level', 'mbs', 'obb', 'lodSelection', 'children', 'geometryData', 'textureData', 'attributeData'];
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
export const gzip = async data => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const BYTES = { UInt8: 1, Int8: 1, UInt16: 2, Int16: 2, UInt32: 4, Int32: 4, Float32: 4, Float64: 8, UInt64: 8, Int64: 8 };

/**
 * archive: SlpkArchive. layers: the open I3sLayer list. options: { exclude: Set of attribute names, removeColors, onProgress(0..1) }
 * Returns a Blob with the new SLPK. Unchanged resources are referenced, not copied.
 */
export async function repack(archive, root, layers, { exclude = new Set(), removeColors = false, onProgress } = {}) {
  const zip = new ZipBuilder(), jobs = [];
  const isBuilding = layers.some(l => l.prefix);
  const json = async (name, value) => zip.add(name + '.json.gz', await gzip(JSON.stringify(value)));

  if (isBuilding) {
    const tree = list => (list || []).map(s => ({ ...pick(s, SUBLAYER_KEYS), ...(s.sublayers ? { sublayers: tree(s.sublayers) } : {}) }));
    await json('3dSceneLayer', { ...pick(root, LAYER_KEYS), sublayers: tree(root.sublayers) });
  }
  for (const l of layers) {
    await json(l.prefix + '3dSceneLayer', layerJson(l.json, exclude, removeColors));
    const kept = l.fields.filter(f => !exclude.has(f.name)), wanted = new Map(); // path without extension -> buffer layout (geometry) or null
    if (l.paged) {
      for (let p = 0; ; p++) {
        const name = archive.find(`${l.prefix}nodepages/${p}`, ['.json.gz', '.json']);
        if (!name) break;
        const page = await archive.json(`${l.prefix}nodepages/${p}`);
        for (const n of page.nodes || []) {
          const g = n.mesh?.geometry, a = n.mesh?.attribute, m = n.mesh?.material;
          const buffers = l.json.geometryDefinitions?.[g?.definition]?.geometryBuffers || [], i = buffers.findIndex(b => b.position && !b.compressedAttributes);
          if (g && i >= 0) wanted.set(`${l.prefix}nodes/${g.resource}/geometries/${i}`, buffers[i]);
          if (a) for (const f of kept) wanted.set(`${l.prefix}nodes/${a.resource}/attributes/${f.key}/0`, null);
          if (m && !removeColors) {
            const set = l.json.textureSetDefinitions?.[l.json.materialDefinitions?.[m.definition]?.pbrMetallicRoughness?.baseColorTexture?.textureSetDefinitionId];
            for (const f of set?.formats || []) if (f.format === 'jpg' || f.format === 'png') wanted.set(`${l.prefix}nodes/${m.resource}/textures/${f.name}`, null);
          }
        }
        jobs.push({ name });
      }
    } else {
      const layout = legacyLayout(l.json), keys = new Set(kept.map(f => f.key)), start = l.prefix + 'nodes/';
      for (const name of archive.entries.keys()) {
        if (!name.startsWith(start)) continue;
        const [, kind, key] = name.slice(start.length).split('/');
        if (/^3dNodeIndexDocument/.test(kind || '')) jobs.push({ name, node: true });
        else if (kind === 'geometries') jobs.push({ name, layout });
        else if (kind === 'attributes' && keys.has(key)) jobs.push({ name });
        else if (kind === 'textures' && !removeColors && !/\.(dds|ktx2?)/i.test(name)) jobs.push({ name });
      }
    }
    for (const [path, layout] of wanted) {
      const name = archive.find(path, ['.bin.gz', '.bin', '.jpg', '.jpeg', '.png', '.gz', '']);
      if (name) jobs.push({ name, layout });
    }
  }

  const seen = new Set(), list = jobs.filter(j => !seen.has(j.name) && seen.add(j.name)); let done = 0;
  const prepare = async j => {
    if (j.node || (j.layout && removeColors)) {
      let b = await archive.bytes(j.name);
      if (isGzip(b)) b = await inflate(b, 'gzip');
      const changed = j.node ? JSON.stringify(nodeJson(JSON.parse(new TextDecoder().decode(b)), exclude, layers, removeColors)) : whiten(b, j.layout);
      const data = await gzip(changed);
      return { name: /\.gz$/.test(j.name) ? j.name : j.name + '.gz', data, crc: crc32(data) };
    }
    const raw = await archive.raw(j.name); // { data: Blob | Uint8Array, crc }
    return { name: j.name, ...raw };
  };
  for (let i = 0; i < list.length; i += 32) {
    for (const r of await Promise.all(list.slice(i, i + 32).map(prepare))) zip.add(r.name, r.data, r.crc);
    done = Math.min(list.length, i + 32); onProgress?.(done / list.length);
  }
  return zip.finish('application/octet-stream');
}

function layerJson(json, exclude, removeColors) {
  const out = pick(json, LAYER_KEYS), has = n => !exclude.has(n);
  out.attributeStorageInfo = (json.attributeStorageInfo || []).filter(a => has(a.name));
  out.fields = (json.fields || []).filter(f => has(f.name)).map(f => pick(f, ['name', 'type', 'alias', 'length']));
  const p = json.popupInfo, infos = p?.fieldInfos || p?.popupElements?.find(e => e.type === 'fields')?.fieldInfos;
  if (p) {
    const used = [...String(p.title || '').matchAll(/\{([^}]+)\}/g)].map(m => m[1]);
    out.popupInfo = { title: used.every(has) ? p.title : '', fieldInfos: (infos || []).filter(f => has(f.fieldName)).map(f => pick(f, ['fieldName', 'label', 'visible'])) };
  }
  if (json.drawingInfo?.renderer?.type === 'simple' && !removeColors) out.drawingInfo = { renderer: pick(json.drawingInfo.renderer, ['type', 'symbol']) };
  if (removeColors) {
    out.materialDefinitions = (json.materialDefinitions || []).map(m => ({ doubleSided: m.doubleSided, pbrMetallicRoughness: {} }));
    delete out.textureSetDefinitions;
  }
  return out;
}

function nodeJson(node, exclude, layers, removeColors) {
  const out = pick(node, NODE_KEYS), banned = layers.flatMap(l => l.fields.filter(f => exclude.has(f.name)).map(f => `/${f.key}/`));
  if (out.attributeData) out.attributeData = out.attributeData.filter(a => !banned.some(k => String(a.href).includes(k)));
  if (removeColors) delete out.textureData;
  return out;
}

function legacyLayout(json) {
  const s = json.store?.defaultGeometrySchema; if (!s) return null;
  const out = { offset: (s.header || []).reduce((n, h) => n + (BYTES[h.type] || 4), 0) || 8 };
  for (const k of s.ordering || []) { const a = s.vertexAttributes?.[k]; if (a) out[k === 'region' ? 'uvRegion' : k] = { type: a.valueType, component: a.valuesPerElement }; }
  return out;
}

/** Replaces the colour of every vertex with white. */
function whiten(buffer, layout) {
  const n = new DataView(buffer).getUint32(0, true); let o = layout.offset ?? 8;
  for (const k of ['position', 'normal', 'uv0', 'color']) {
    const a = layout[k]; if (!a) continue;
    const size = n * a.component * (BYTES[a.type] || 4);
    if (k === 'color') new Uint8Array(buffer, o, size).fill(255);
    o += size;
  }
  return buffer;
}
