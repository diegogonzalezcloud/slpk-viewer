// model-layer.js · draws I3S layers inside MapLibre with three.js: streaming with levels of detail,
// memory limit, picking and highlighting.
import * as THREE from 'three';
import { EARTH, lonLatToMerc, mercToLonLat, heightUnit } from '../geo.js';
import { Footprint } from './footprint.js';

const MAX_LOADS = 8;
const MB = 2 ** 20;

const VERT = /* glsl */`
  #ifdef HAS_COLOR
  attribute vec4 aColor; varying vec4 vColor;
  #endif
  #ifdef HAS_NORMAL
  attribute vec4 aNormal; varying vec3 vNormal;
  #endif
  #ifdef HAS_MAP
  attribute vec2 aUv; varying vec2 vUv;
  #ifdef HAS_REGION
  attribute vec4 aRegion; varying vec4 vRegion;
  #endif
  #endif
  #ifdef HAS_FEATURE
  attribute float aFeature;
  #endif
  uniform float uSelected; varying float vSelected; varying vec3 vPos;
  void main() {
    #ifdef HAS_COLOR
    vColor = aColor;
    #endif
    #ifdef HAS_NORMAL
    vNormal = aNormal.xyz;
    #endif
    #ifdef HAS_MAP
    vUv = aUv;
    #ifdef HAS_REGION
    vRegion = aRegion;
    #endif
    #endif
    #ifdef HAS_FEATURE
    vSelected = abs(aFeature - uSelected) < 0.5 ? 1.0 : 0.0;
    #else
    vSelected = uSelected == 0.0 ? 1.0 : 0.0;
    #endif
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const FRAG = /* glsl */`
  uniform vec4 uColor; uniform float uCutoff;
  #ifdef HAS_COLOR
  varying vec4 vColor;
  #endif
  #ifdef HAS_NORMAL
  varying vec3 vNormal;
  #endif
  #ifdef HAS_MAP
  uniform sampler2D uMap; varying vec2 vUv;
  #ifdef HAS_REGION
  varying vec4 vRegion;
  #endif
  #endif
  varying float vSelected; varying vec3 vPos;
  void main() {
    vec4 c = uColor;
    #ifdef HAS_COLOR
    c *= vColor;
    #endif
    #ifdef HAS_MAP
    #ifdef HAS_REGION
    vec2 size = vRegion.zw - vRegion.xy;
    c *= textureGrad(uMap, fract(vUv) * size + vRegion.xy, dFdx(vUv) * size, dFdy(vUv) * size);
    #else
    c *= texture2D(uMap, vUv);
    #endif
    #endif
    if (c.a <= max(uCutoff, 0.01)) discard;
    vec3 n = vec3(0.0);
    #ifdef HAS_NORMAL
    n = vNormal;
    #endif
    if (dot(n, n) < 0.01) { n = cross(dFdx(vPos), dFdy(vPos)); if (n.z < 0.0) n = -n; }
    n = normalize(n + vec3(0.0, 0.0, 1e-6));
    if (n.z < -0.2) n = -n; // the map is always seen from above: floors drawn upside down are lit as floors
    float light = 0.62 + 0.12 * n.z + 0.34 * max(dot(n, normalize(vec3(-0.45, -0.6, 0.75))), 0.0);
    c.rgb = min(c.rgb * light, 1.0);
    if (vSelected > 0.5) { c.rgb = mix(c.rgb, vec3(0.0, 0.75, 1.0), 0.65); c.a = 1.0; }
    gl_FragColor = c;
  }`;
const PICK_VERT = /* glsl */`
  in float aFeature; flat out highp float vF;
  void main() { vF = aFeature; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const PICK_FRAG = /* glsl */`
  precision highp float; precision highp int;
  flat in highp float vF; uniform uint uBase; out vec4 color;
  void main() {
    uint id = uBase + uint(max(vF, 0.0) + 0.5);
    color = vec4(float(id & 255u), float((id >> 8) & 255u), float((id >> 16) & 255u), float((id >> 24) & 255u)) / 255.0;
  }`;

/** A few workers sharing the decoding jobs. */
class Decoder {
  constructor(url) {
    this.jobs = new Map(); this.seq = 0;
    this.workers = Array.from({ length: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)) }, () => {
      const w = new Worker(url); w.load = 0;
      w.onmessage = ({ data }) => { const j = this.jobs.get(data.id); this.jobs.delete(data.id); w.load--; data.error ? j.reject(new Error(data.error)) : j.resolve(data); };
      w.onerror = e => { for (const [id, j] of this.jobs) if (j.w === w) { this.jobs.delete(id); j.reject(new Error(e.message || 'Worker error')); } w.load = 0; };
      return w;
    });
  }
  run(job) {
    const w = this.workers.reduce((a, b) => b.load < a.load ? b : a), id = ++this.seq;
    w.load++;
    return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject, w }); w.postMessage({ ...job, id }, [job.buffer]); });
  }
  dispose() { this.workers.forEach(w => w.terminate()); this.jobs.clear(); }
}

export class ModelLayer {
  id = 'slpk-model'; type = 'custom'; renderingMode = '3d';

  /** layers: [{ layer: I3sLayer, crs }] */
  constructor(layers, root, { workerUrl, onFootprint, onStats, onError } = {}) {
    Object.assign(this, { root, onFootprint, onStats, onError });
    this.offset = 0; this.budget = (navigator.deviceMemory && navigator.deviceMemory < 8 ? 300 : 800) * MB;
    this.loading = 0; this.bytes = 0; this.frame = 0; this.errors = 0; this.selected = null; this.loaded = new Set();
    this.scene = new THREE.Scene(); this.camera = new THREE.Camera(); this.layers = [];
    this.#place(layers);
    this.decoder = new Decoder(workerUrl || new URL('../worker/decode.js', import.meta.url));
  }

  #place(layers) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { layer, crs } of layers) {
      const e = this.#extent(layer, crs);
      if (!e) continue;
      x0 = Math.min(x0, e[0]); y0 = Math.min(y0, e[1]); x1 = Math.max(x1, e[2]); y1 = Math.max(y1, e[3]);
    }
    if (!(x1 >= x0)) throw Object.assign(new Error('EXTENT'), { code: 'EXTENT' });
    this.origin = [(x0 + x1) / 2, (y0 + y1) / 2];
    this.center = mercToLonLat(...this.origin);
    this.k = 1 / Math.cos(this.center[1] * Math.PI / 180); // Mercator stretch at this latitude
    this.bounds = [mercToLonLat(x0, y0), mercToLonLat(x1, y1)];
    const [ox, oy] = this.origin;
    this.footprint = new Footprint([x0 - ox, y0 - oy, x1 - ox, y1 - oy], this.origin, this.k);
    for (const { layer, crs } of layers) {
      this.layers.push({ layer, crs, unit: heightUnit(layer.json), visible: !layer.hiddenByDefault,
        normals: !/earth-centered/i.test(layer.json.store?.normalReferenceFrame || '') });
    }
  }

  #extent(layer, crs) {
    const f = layer.json.fullExtent, list = f ? [f.xmin, f.ymin, f.xmax, f.ymax] : layer.json.store?.extent;
    if (list?.length === 4 && list.every(Number.isFinite)) {
      const sr = f?.spatialReference, wkid = sr?.latestWkid || sr?.wkid;
      const to = wkid === 4326 ? lonLatToMerc : crs.toMerc;
      const p = [to(list[0], list[1]), to(list[2], list[1]), to(list[2], list[3]), to(list[0], list[3])];
      const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
      if ([...xs, ...ys].every(Number.isFinite)) return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
    const n = layer.nodes.get(layer.rootId);
    if (!n?.center) return null;
    const c = crs.toMerc(n.center[0], n.center[1]), r = Math.hypot(...n.half) * (crs.kind === 'merc' ? 1 : 1.5);
    return [c[0] - r, c[1] - r, c[0] + r, c[1] + r];
  }

  onAdd(map, gl) {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.pickTarget = new THREE.WebGLRenderTarget(1, 1);
    this.pickMaterial = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: PICK_VERT, fragmentShader: PICK_FRAG, uniforms: { uBase: { value: 0 } }, side: THREE.DoubleSide, blending: THREE.NoBlending });
  }
  onRemove() { this.dispose(); }
  dispose() {
    this.disposed = true; this.decoder.dispose(); this.pickRequest?.resolve(null);
    for (const n of [...this.loaded]) this.#unload(n);
    this.pickTarget?.dispose(); this.pickMaterial?.dispose();
  }

  /** Vertical shift in metres applied to the model (view only, the file is not changed). */
  setOffset(m) { this.offset = m; this.repaint(); }
  repaint() { if (!this.disposed) this.map?.triggerRepaint(); }

  /** Node sphere in local coordinates. */
  #locate(l, n) {
    if (n.local) return;
    const [x, y] = l.crs.toMerc(n.center[0], n.center[1]), [hx, hy, hz] = n.half, k = this.k;
    n.local = [x - this.origin[0], y - this.origin[1], n.center[2] * l.unit * k];
    n.radius = l.crs.kind === 'merc' ? Math.hypot(hx, hy, hz * l.unit * k) : Math.hypot(hx, hy, hz * l.unit) * k;
  }

  render(gl, matrix) {
    if (this.disposed) return;
    // MapLibre's matrix is relative to the relief height at the map centre
    const s = 1 / EARTH, ground = this.map.getTerrain() ? this.map.transform.elevation : 0;
    const m = new THREE.Matrix4().fromArray(matrix)
      .multiply(new THREE.Matrix4().makeTranslation(0.5 + this.origin[0] * s, 0.5 - this.origin[1] * s, (this.offset - ground) * this.k * s))
      .multiply(new THREE.Matrix4().makeScale(s, -s, s));
    this.camera.projectionMatrix.copy(m);
    this.#select(m);
    this.renderer.resetState();
    if (this.pickRequest) this.#pick();
    this.renderer.render(this.scene, this.camera);
    this.renderer.resetState();
  }

  // ---- level of detail ----
  #select(m) {
    this.frame++;
    const e = m.elements, half = this.map.getCanvas().clientHeight / 2;
    this.frustum ??= new THREE.Frustum(); this.frustum.setFromProjectionMatrix(m);
    const scaleY = Math.hypot(e[1], e[5], e[9]) * half, scaleW = Math.hypot(e[3], e[7], e[11]);
    const sphere = new THREE.Sphere(), wanted = [], chosen = [];
    let waiting = 0;
    const ready = () => this.repaint();

    // Returns true when the area of the node is completely covered by what has been chosen
    const visit = (l, id) => {
      const n = l.layer.node(id, ready);
      if (n === null) { waiting++; return false; }
      if (!n || !n.center) return true;
      this.#locate(l, n);
      sphere.center.set(...n.local); sphere.radius = n.radius;
      if (!this.frustum.intersectsSphere(sphere)) return true;
      const w = e[3] * n.local[0] + e[7] * n.local[1] + e[11] * n.local[2] + e[15] - n.radius * scaleW;
      const px = w > 0 ? 2 * n.radius * scaleY / w : 1e9; // diameter on screen
      if (px < 1.5) return true;
      const metric = n.metric || l.layer.metric, size = metric === 'maxScreenThresholdSQ' ? px * px * Math.PI / 4 : px;
      const refine = n.children.length && (!n.geometry || n.state === 'error' || size > (n.threshold ?? 500));
      if (refine) {
        const mark = chosen.length; let all = true;
        for (const c of n.children) if (!visit(l, c)) all = false;
        if (all) return true;
        if (n.state === 'ready') { chosen.length = mark; chosen.push(n); return true; } // keep the parent until every child is ready
        return false;
      }
      if (!n.geometry || n.state === 'error') return true;
      n.used = this.frame;
      if (n.state === 'ready') { chosen.push(n); return true; }
      wanted.push({ l, n, px });
      for (const c of n.children) { const child = l.layer.nodes.get(c); if (child?.state === 'ready') chosen.push(child); }
      return false;
    };
    for (const l of this.layers) if (l.visible) visit(l, l.layer.rootId);

    for (const n of this.loaded) n.mesh.visible = false;
    for (const n of chosen) { n.mesh.visible = true; n.used = this.frame; }
    wanted.sort((a, b) => b.px - a.px);
    this.shown = chosen;
    this.#trim();
    this.limited = wanted.length > 0 && this.bytes > this.budget; // everything in view does not fit: the largest parts stay
    if (!this.limited) for (const { l, n } of wanted) { if (this.loading >= MAX_LOADS) break; if (!n.state) this.#load(l, n); }
    const busy = waiting + (this.limited ? this.loading : wanted.length);
    if (busy !== this.busy || chosen.length !== this.shownCount || this.statsDirty) { this.busy = busy; this.shownCount = chosen.length; this.statsDirty = false; this.onStats?.(this.stats()); }
  }

  stats() {
    let triangles = 0, features = 0;
    for (const n of this.shown || []) { triangles += n.vertices / 3; features += n.features; }
    return { busy: this.busy, limited: this.limited, nodes: this.shown?.length || 0, loadedNodes: this.loaded.size, triangles, features, bytes: this.bytes, errors: this.errors };
  }

  async #load(l, n) {
    n.state = 'loading'; this.loading++;
    try {
      const textured = !!n.material.textures?.length, g = await l.layer.geometry(n);
      const [d, bitmap] = await Promise.all([
        this.decoder.run({ buffer: g.buffer, attributes: g.attributes, offset: g.offset, headerTypes: g.headerTypes, center: n.center, localCenter: n.local, origin: this.origin, k: this.k, unit: l.unit,
          crs: { kind: l.crs.kind, def: l.crs.def }, textured, useNormals: l.normals, useColors: l.layer.useColors, grid: n.drawnInFootprint ? null : this.footprint.grid }),
        textured ? l.layer.texture(n).catch(() => null) : null,
      ]);
      if (this.disposed) return;
      this.#build(l, n, d, bitmap);
      if (d.patch) { n.drawnInFootprint = true; if (this.footprint.add(d.patch)) this.onFootprint?.(); }
    } catch (e) {
      if (this.disposed) return;
      n.state = 'error'; this.errors++; this.onError?.(e);
    } finally { this.loading--; this.statsDirty = true; this.repaint(); }
  }

  #build(l, n, d, bitmap) {
    const g = new THREE.BufferGeometry(), defines = {}; let bytes = 0;
    const add = (name, array, size, normalized, define) => {
      if (!array) return;
      bytes += array.byteLength; if (define) defines[define] = 1;
      g.setAttribute(name, new THREE.BufferAttribute(array, size, normalized).onUpload(function () { this.array = null; })); // the GPU copy is enough
    };
    add('position', d.position, 3, false); add('aNormal', d.normal, 4, true, 'HAS_NORMAL'); add('aColor', d.color, 4, true, 'HAS_COLOR'); add('aFeature', d.feature, 1, false, 'HAS_FEATURE');
    let map = null;
    if (bitmap && d.uv) {
      add('aUv', d.uv, 2, false, 'HAS_MAP'); add('aRegion', d.region, 4, true, 'HAS_REGION');
      map = new THREE.Texture(bitmap); map.flipY = false; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.anisotropy = 4; map.needsUpdate = true;
      bytes += bitmap.width * bitmap.height * 5.33; map.onUpdate = () => bitmap.close?.();
    }
    g.setDrawRange(0, d.vertexCount);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), n.radius); // three cannot compute it once the arrays are released
    const c = n.material.color || [1, 1, 1, 1], { tint } = l.layer, blend = n.material.blend || d.translucent;
    const material = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, defines, side: THREE.DoubleSide, transparent: blend,
      uniforms: { uColor: { value: new THREE.Vector4(c[0] * tint[0], c[1] * tint[1], c[2] * tint[2], blend ? c[3] ?? 1 : 1) }, uCutoff: { value: n.material.cutoff || 0 }, uMap: { value: map }, uSelected: { value: -2 } } });
    const mesh = new THREE.Mesh(g, material);
    mesh.position.set(...n.local); mesh.frustumCulled = false; mesh.visible = false;
    mesh.onBeforeRender = (_r, _s, _c, _g, mat) => { if (mat === this.pickMaterial) { mat.uniforms.uBase.value = mesh.userData.base; mat.uniformsNeedUpdate = true; } };
    Object.assign(n, { mesh, map, bytes, vertices: d.vertexCount, features: d.featureCount || 1, owner: l, state: 'ready', used: this.frame });
    this.scene.add(mesh); this.loaded.add(n); this.bytes += bytes;
    if (this.selected?.node === n) material.uniforms.uSelected.value = this.selected.index;
  }

  #unload(n) {
    this.scene.remove(n.mesh); n.mesh.geometry.dispose(); n.mesh.material.dispose(); n.map?.dispose();
    this.bytes -= n.bytes; this.loaded.delete(n); n.mesh = n.map = null; n.state = undefined;
  }
  /** Over the memory limit, frees the nodes that have not been used for longest. */
  #trim() {
    if (this.bytes <= this.budget) return;
    for (const n of [...this.loaded].filter(n => n.used < this.frame - 2).sort((a, b) => a.used - b.used)) {
      if (this.bytes <= this.budget * 0.85) break;
      this.#unload(n);
    }
  }

  // ---- picking ----
  /** Object under a screen point (CSS pixels): { layer, node, index } or null. */
  pick(point) { return new Promise(resolve => { this.pickRequest?.resolve(null); this.pickRequest = { point, resolve }; this.repaint(); }); }

  #pick() { // draws one pixel with the object numbers as colours
    const { point, resolve } = this.pickRequest; this.pickRequest = null;
    const c = this.map.getCanvas(), w = c.clientWidth, h = c.clientHeight, old = this.camera.projectionMatrix.clone();
    const x = 2 * (point.x + 0.5) / w - 1, y = 1 - 2 * (point.y + 0.5) / h;
    this.camera.projectionMatrix.premultiply(new THREE.Matrix4().makeTranslation(-x, -y, 0)).premultiply(new THREE.Matrix4().makeScale(w, h, 1));
    let base = 1;
    for (const n of this.shown) { n.mesh.userData.base = base; base += n.features; }
    const { renderer } = this, rgba = new Uint8Array(4);
    this.scene.overrideMaterial = this.pickMaterial;
    renderer.setRenderTarget(this.pickTarget); renderer.setClearColor(0, 0); renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.readRenderTargetPixels(this.pickTarget, 0, 0, 1, 1, rgba);
    renderer.setRenderTarget(null); renderer.resetState();
    this.scene.overrideMaterial = null; this.camera.projectionMatrix.copy(old);
    const id = (rgba[0] | rgba[1] << 8 | rgba[2] << 16 | rgba[3] << 24) >>> 0;
    const node = id ? this.shown.find(n => id >= n.mesh.userData.base && id < n.mesh.userData.base + n.features) : null;
    resolve(node ? { layer: node.owner.layer, node, index: id - node.mesh.userData.base } : null);
  }

  select(hit) {
    if (this.selected?.node.mesh) this.selected.node.mesh.material.uniforms.uSelected.value = -2;
    this.selected = hit;
    if (hit?.node.mesh) hit.node.mesh.material.uniforms.uSelected.value = hit.index;
    this.repaint();
  }
}
