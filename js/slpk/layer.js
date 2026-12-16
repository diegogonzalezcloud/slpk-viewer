// layer.js · reads the structure of one I3S mesh layer: node tree (1.7 node pages or older node documents),
// materials, geometry layouts and attributes. No drawing here.
import { inflate, isGzip } from './archive.js';

const MESH = new Set(['3dobject', 'integratedmesh']);

/** Opens every drawable layer of a package. Building scene layers contain several. */
export async function openLayers(source) {
  const root = await source.root();
  if (!root) throw Object.assign(new Error('NOT_SLPK'), { code: 'NOT_SLPK' });
  const type = String(root.layerType || '').toLowerCase();
  if (MESH.has(type)) return { root, layers: [new I3sLayer(source, root, '')] };
  if (type === 'building') {
    const layers = [], walk = async list => {
      for (const s of list || []) {
        if (s.sublayers?.length) { await walk(s.sublayers); continue; }
        if (s.layerType && !MESH.has(String(s.layerType).toLowerCase())) continue;
        const prefix = `sublayers/${s.id}/`;
        const json = await source.json(prefix + '3dSceneLayer') || await source.json(prefix.slice(0, -1));
        if (json?.store || json?.nodePages) layers.push(new I3sLayer(source, json, prefix, s));
      }
    };
    await walk(root.sublayers);
    if (layers.length) return { root, layers };
  }
  throw Object.assign(new Error('LAYER_TYPE'), { code: 'LAYER_TYPE', type: root.layerType || '?' });
}

const legacyId = href => String(href || '').replace(/\/+$/, '').split('/').pop();

export class I3sLayer {
  constructor(source, json, prefix, info) {
    Object.assign(this, { source, json, prefix });
    this.name = info?.alias || info?.name || json.alias || json.name || 'SLPK';
    this.hiddenByDefault = info?.visibility === false;
    this.paged = !!json.nodePages;
    this.perPage = json.nodePages?.nodesPerPage || json.nodePages?.nodesPerIndexBlock || 64;
    this.metric = json.nodePages?.lodSelectionMetricType || 'maxScreenThreshold';
    this.nodes = new Map(); this.pending = new Map();
    this.rootId = this.paged ? (json.nodePages.rootIndex || 0) : legacyId(json.store?.rootNode || 'root');
    this.fields = (json.attributeStorageInfo || []).map(s => ({ ...s, alias: json.fields?.find(f => f.name === s.name)?.alias || s.name, esri: json.fields?.find(f => f.name === s.name)?.type }));
    this.buffers = new Map();
    // Colour defined by the layer style, when the geometry does not include it
    const symbol = json.drawingInfo?.renderer?.type === 'simple' ? json.drawingInfo.renderer.symbol?.symbolLayers?.[0]?.material : null;
    const apply = json.cachedDrawingInfo?.color === false && symbol?.color?.length >= 3;
    this.tint = apply ? symbol.color.slice(0, 3).map(c => c / 255) : [1, 1, 1];
    this.useColors = !(apply && symbol.colorMixMode === 'replace');
  }

  /** Returns the node if it is in memory; otherwise null, and asks for it (onReady is called when it arrives). */
  node(id, onReady) {
    const n = this.nodes.get(id);
    if (n !== undefined) return n;
    const key = this.paged ? Math.floor(id / this.perPage) : id;
    if (!this.pending.has(key)) this.pending.set(key, (this.paged ? this.#page(key) : this.#document(id)).catch(() => {}).then(() => { if (!this.nodes.has(id)) this.nodes.set(id, false); this.pending.delete(key); onReady?.(); }));
    return null;
  }
  async loadNode(id) { if (!this.nodes.has(id)) { this.node(id); await this.pending.get(this.paged ? Math.floor(id / this.perPage) : id); } return this.nodes.get(id) || null; }

  async #page(page) {
    const data = await this.source.json(`${this.prefix}nodepages/${page}`);
    (data?.nodes || []).forEach((n, i) => {
      const id = n.index ?? page * this.perPage + i, g = n.mesh?.geometry, m = n.mesh?.material;
      const def = g && this.json.geometryDefinitions?.[g.definition];
      this.nodes.set(id, {
        id, children: n.children || [], center: n.obb?.center || n.mbs?.slice(0, 3), half: n.obb?.halfSize || [n.mbs?.[3], 0, 0], threshold: n.lodThreshold,
        geometry: def && g.vertexCount !== 0 ? { path: `${this.prefix}nodes/${g.resource}/geometries/`, buffers: def.geometryBuffers } : null,
        attributePath: n.mesh?.attribute ? `${this.prefix}nodes/${n.mesh.attribute.resource}/attributes/` : null,
        material: m ? this.#material(m.definition, `${this.prefix}nodes/${m.resource}/textures/`) : {},
        featureCount: g?.featureCount || 0,
      });
    });
  }

  async #document(id) { // I3S 1.6 and older
    const d = await this.source.json(`${this.prefix}nodes/${id}/3dNodeIndexDocument`) || await this.source.json(`${this.prefix}nodes/${id}`);
    if (!d) return;
    const lod = d.lodSelection?.find(l => l.metricType === 'maxScreenThresholdSQ') || d.lodSelection?.[0];
    const schema = this.json.store?.defaultGeometrySchema;
    const order = [...(schema?.ordering || []).map(k => [k, schema.vertexAttributes?.[k]]), ...(schema?.featureAttributeOrder || []).map(k => [k === 'id' ? 'featureId' : k, schema.featureAttributes?.[k]])];
    const buffer = { offset: 0 }, headerTypes = (schema?.header || []).map(h => h.type);
    buffer.offset = headerTypes.reduce((s, t) => s + (/64/.test(t) ? 8 : 4), 0) || 8;
    buffer.headerTypes = headerTypes.length ? headerTypes : undefined;
    for (const [k, a] of order) if (a) buffer[k === 'region' ? 'uvRegion' : k] = { type: a.valueType, component: a.valuesPerElement };
    const textured = !!d.textureData?.length;
    this.nodes.set(id, {
      id, children: (d.children || []).map(c => c.id ?? legacyId(c.href)), center: d.obb?.center || d.mbs?.slice(0, 3), half: d.obb?.halfSize || [d.mbs?.[3], 0, 0],
      threshold: lod?.maxError, metric: lod?.metricType,
      geometry: d.geometryData?.length ? { path: `${this.prefix}nodes/${id}/geometries/`, buffers: [buffer] } : null,
      attributePath: d.attributeData?.length ? `${this.prefix}nodes/${id}/attributes/` : null,
      material: textured ? { textures: [{ path: `${this.prefix}nodes/${id}/textures/${legacyId(d.textureData[0].href)}`, format: 'jpg' }] } : {},
      featureCount: 0,
    });
  }

  #material(index, path) {
    const m = this.json.materialDefinitions?.[index], p = m?.pbrMetallicRoughness || {};
    const set = this.json.textureSetDefinitions?.[p.baseColorTexture?.textureSetDefinitionId];
    return {
      color: p.baseColorFactor, blend: m?.alphaMode === 'blend', cutoff: m?.alphaMode === 'mask' ? (m.alphaCutoff ?? 0.25) : 0,
      textures: (set?.formats || []).filter(f => f.format === 'jpg' || f.format === 'png').map(f => ({ path: path + f.name, format: f.format })),
      missingTexture: !!set && !set.formats?.some(f => f.format === 'jpg' || f.format === 'png'),
    };
  }

  /** Compressed geometry bytes plus the layout needed to decode them. */
  async geometry(node) {
    const { path, buffers } = node.geometry, i = buffers.findIndex(b => b.position && !b.compressedAttributes);
    if (i < 0) throw Object.assign(new Error('DRACO'), { code: 'DRACO' });
    const b = buffers[i], buffer = await this.source.binary(path + i);
    if (!buffer) throw new Error('Missing geometry');
    const attributes = ['position', 'normal', 'uv0', 'color', 'uvRegion', 'featureId', 'faceRange'].filter(k => b[k]).map(k => ({ key: k, ...b[k] }));
    return { buffer, attributes, offset: b.offset ?? 8, headerTypes: b.headerTypes || ['UInt32', 'UInt32'] };
  }

  async texture(node) {
    for (const t of node.material.textures || []) {
      const blob = await this.source.image(t.path, t.format);
      if (blob) return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    }
    return null;
  }

  /** Attribute values of one object. Returns [{ name, alias, type, value }]. */
  async attributes(node, index) {
    if (!node.attributePath) return [];
    return Promise.all(this.fields.map(async f => {
      let value = null;
      try { value = readValue(await this.#attributeBuffer(node, f), f, index); } catch { /* damaged attribute: shown empty */ }
      return { name: f.name, alias: f.alias, type: f.esri, value };
    }));
  }

  #attributeBuffer(node, f) {
    const path = `${node.attributePath}${f.key}/0`;
    if (!this.buffers.has(path)) {
      if (this.buffers.size > 400) this.buffers.delete(this.buffers.keys().next().value);
      this.buffers.set(path, this.source.binary(path).then(b => b && isGzip(b) ? inflate(b, 'gzip', 512 * 2 ** 20) : b));
    }
    return this.buffers.get(path);
  }
}

const TYPES = { Oid32: ['getUint32', 4], UInt32: ['getUint32', 4], Int32: ['getInt32', 4], UInt16: ['getUint16', 2], Int16: ['getInt16', 2], UInt8: ['getUint8', 1], Int8: ['getInt8', 1], Float32: ['getFloat32', 4], Float64: ['getFloat64', 8], Oid64: ['getBigUint64', 8], UInt64: ['getBigUint64', 8], Int64: ['getBigInt64', 8] };

export function readValue(buffer, f, index) {
  if (!buffer) return null;
  const d = new DataView(buffer), count = d.getUint32(0, true), type = f.attributeValues?.valueType || 'String';
  if (index < 0 || index >= count) return null;
  if (type !== 'String') {
    const [get, size] = TYPES[type] || [];
    if (!get) return null;
    const v = d[get]((size === 8 ? 8 : 4) + index * size, true); // 8-byte values are aligned to 8
    return typeof v === 'bigint' ? Number(v) : Number.isNaN(v) ? null : v;
  }
  let o = 8 + count * 4;
  for (let i = 0; i < index; i++) o += d.getUint32(8 + i * 4, true);
  const n = d.getUint32(8 + index * 4, true);
  return n ? new TextDecoder().decode(new Uint8Array(buffer, o, n)).replace(/\0+$/, '') : '';
}
