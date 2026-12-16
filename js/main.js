// main.js · user interface: opens the files as layers, controls the base map and finds the clicked object.
import { BlobSource, SlpkArchive, inflate, isGzip, openUrl } from './slpk/archive.js';
import { openLayers } from './slpk/layer.js';
import { resolveCrs } from './geo.js';
import { fromZip, sortFiles } from './files.js';
import { fromGeoJson, readShapefile } from './shp/shapefile.js';
import { BASES, BEFORE_3D, buildStyle, setBase, setBuildings, setHidden, setTerrain } from './map/basemaps.js';
import { refreshBuildings, registerBuildings } from './map/building-tiles.js';
import { ModelLayer, graphicsMemory, pickModels } from './map/model-layer.js';
import { COLORS, ShapeLayer, shapesAt } from './map/shape-layer.js';
import { readEmbedded, setupExport } from './export/exporter.js';
import { refreshDetails, showDetails, titleOf } from './details.js';
import { getLang, setLang, t } from './i18n.js';
import { VERSION } from './version.js';

const $ = id => document.getElementById(id);
const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e; };
const PREFS = 'slpk-viewer-prefs', SAME_PLACE = 100; // metres, see updateHeight()
/** Only in exported pages: { title, settings, camera, layers }. */
const page = JSON.parse($('viewer-config')?.textContent || 'null');
const local = location.protocol === 'file:';
const bases = local ? BASES.filter(b => b !== 'osm') : BASES; // OpenStreetMap does not serve its tiles to local files
const prefs = { base: 'osm', buildings: true, terrain: true, hide: '3d', lang: (navigator.language || '').startsWith('es') ? 'es' : 'en' };
if (page) Object.assign(prefs, page.settings);
else try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS) || '{}')); } catch { /* storage blocked */ }
if (!bases.includes(prefs.base)) prefs.base = bases[0];
const save = () => { if (!page) try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* ignore */ } };
const num = n => Math.round(n).toLocaleString(getLang());
const size = b => b > 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : (b / 2 ** 20).toFixed(1) + ' MB';

/** Open layers, in order. Common: { kind, name, visible, info, bounds }.
 *  'slpk': { model, archive, root, errors, footprint, ground, area, samples, natural, shift, lift }
 *  'shp': { shape, data }.  'crs': a shapefile waiting for the user to say its coordinate system: { read }. */
const layers = [];
const slpks = () => layers.filter(l => l.kind === 'slpk'), shapes = () => layers.filter(l => l.kind === 'shp');
let map, colorCount = 0;

// ---- map ----
function startMap() {
  registerBuildings();
  try { map = new maplibregl.Map({ container: 'map', style: buildStyle(), center: [-3.7, 40.4], zoom: 4, maxPitch: 80, maxZoom: 23, antialias: true, attributionControl: { compact: false } }); }
  catch { addError('', t('noWebgl')); return Promise.reject(new Error('WebGL')); }
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  const scale = new maplibregl.ScaleControl();
  map.addControl(scale, 'bottom-left');
  map.on('click', onClick);
  map.on('sourcedata', e => { if (e.sourceId === 'terrain' && e.tile) updateHeight(); });
  map.on('idle', () => {
    updateHeight(); refreshBuildings(map);
    if (/NaN/.test(document.querySelector('.maplibregl-ctrl-scale').textContent)) scale._onMove(); // measured before the relief was ready
  });
  return new Promise(r => map.once('style.load', () => { setBase(map, prefs.base); setBuildings(map, prefs.buildings); applyTerrain(); map.on('zoomend', applyTerrain); updateHidden(); r(); }));
}

/** The relief is not used on maps of whole countries: it cannot be seen there, and MapLibre hides points behind it. */
function applyTerrain() {
  const on = prefs.terrain && map.getZoom() > 5;
  if (on !== !!map.getTerrain()) { setTerrain(map, on); updateHeight(); }
}

/** The base map is hidden under all the visible models together. */
function updateHidden() {
  const list = slpks().filter(l => l.visible && l.footprint).map(l => l.footprint);
  setHidden(map, prefs.hide, list.length ? { area: { type: 'MultiPolygon', coordinates: list.flatMap(f => f.area.coordinates) }, covers: (x, y) => list.some(f => f.covers(x, y)) } : null);
}

const overlap = (a, b) => a[0][0] <= b[1][0] && b[0][0] <= a[1][0] && a[0][1] <= b[1][1] && b[0][1] <= a[1][1];

/** Places the models on what is drawn: the relief, or the flat map. The relief is approximate (in cities it includes part
 *  of the buildings), so the whole footprint is compared with it instead of trusting the elevations.
 *  Models in the same place move together, following the largest one, so that they keep their relative heights. The
 *  exception is when their elevations are so different that they cannot have the same origin. */
function updateHeight() {
  const list = slpks().filter(l => l.ground !== null), relief = !!map?.getTerrain();
  if (!list.length) return;
  const complete = relief && map.isSourceLoaded('terrain');
  for (const l of list) {
    if (!relief) { l.natural = -l.ground; continue; }
    const base = map.transform.elevation, diffs = [];
    for (const p of l.samples) {
      const e = map.queryTerrainElevation(p.lngLat);
      if (e !== null && (complete || Math.abs(e + base) > 1e-6)) diffs.push(e + base - p.low); // where the relief is still missing MapLibre says 0
    }
    if (diffs.length > l.samples.length / 3) {
      diffs.sort((a, b) => a - b);
      const shift = diffs[Math.floor((diffs.length - 1) * 0.6)];
      if (Math.abs(shift - (l.relief ?? Infinity)) >= 1.5) l.relief = shift; // the detail of the relief changes with the zoom
    }
    l.natural = l.relief ?? -l.ground; // on the flat map until the relief arrives
  }
  const ready = list.filter(l => l.natural !== null), bigger = (a, b) => a.area - b.area || layers.indexOf(b) - layers.indexOf(a);
  for (const l of ready) {
    let ref = l, next;
    while ((next = ready.filter(o => bigger(o, ref) > 0 && overlap(o.bounds, ref.bounds)).sort(bigger).pop())) ref = next;
    l.shift = Math.abs(ref.natural - l.natural) < SAME_PLACE ? ref.natural : l.natural;
    if (Math.abs(l.shift + l.lift - l.model.offset) > 0.01) l.model.setOffset(l.shift + l.lift);
  }
  showHeight();
}

let footprintTimer = 0, footprintRuns = 0;
function footprintChanged(layer) {
  layer.dirty = true;
  if (footprintTimer) return;
  footprintTimer = setTimeout(() => {
    footprintTimer = 0; footprintRuns++;
    for (const l of slpks()) if (l.dirty) {
      l.dirty = false; l.ground ??= l.model.footprint.ground();
      l.footprint = l.model.footprint.snapshot(); l.samples = l.model.footprint.samples(); l.area = l.model.footprint.size();
    }
    updateHidden(); updateHeight();
  }, footprintRuns ? 1500 : 150);
}

// ---- messages ----
let opening = ''; // text of the file that is being opened
function addError(name, text) { const p = el('p', 'bad', (name ? name + ': ' : '') + text); $('errors').append(p); }
function explain(e) {
  const m = e?.message || String(e);
  const texts = { LAYER_TYPE: () => t('errType', { type: e.type }), CRS: () => t('errCrs', { crs: e.crs }), EXTENT: () => t('errExtent'), NOT_SLPK: () => t('errNotSlpk'), URL: () => t('errUrl', { msg: m }), URL_BAD: () => t('errUrlBad'), FOLDER: () => t('errFolder') };
  const own = { NOT_ZIP: 'errNotZip', SHP_BAD: 'errShpBad', SHP_EMPTY: 'errShpEmpty', SHP_MULTIPATCH: 'errShpMultipatch', SHP_MISSING: 'errShpMissing', SHP_BIG: 'errShpBig', FILE_TYPE: 'errFileType', ZIP_EMPTY: 'errZipEmpty' };
  return texts[e?.code]?.() ?? (own[e?.code || m] ? t(own[e?.code || m]) : t('errAny', { msg: m }));
}
function showStatus() {
  const list = slpks().filter(l => l.visible), stats = list.map(l => l.model.stats()), sum = k => stats.reduce((s, x) => s + (x[k] || 0), 0), errors = sum('errors');
  const [kind, text] = opening ? ['', opening] : sum('busy') ? ['', t('loading')] : stats.some(s => s.limited) ? ['warn', t('limited')]
    : errors ? ['bad', list.some(l => l.errors.has('DRACO')) ? t('errDraco') : t('errParts', { n: errors })] : layers.length ? ['ok', t('ready')] : ['', ''];
  $('status').replaceChildren(...(text ? [el('span', kind, text)] : []));
  const rows = [['objects', num(sum('features'))], ['triangles', num(sum('triangles'))], ['memory', size(graphicsMemory())]];
  $('facts').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', t(k)), el('dd', '', v)]));
  $('facts').classList.toggle('hidden', !!page || !slpks().length);
}

// ---- layers ----
/** saved: settings of a layer in an exported page. */
async function addSlpk(name, open, saved = {}) {
  const archive = await open(), { root, layers: parts } = await openLayers(archive), list = [];
  for (const layer of parts) {
    await layer.loadNode(layer.rootId);
    list.push({ layer, crs: await resolveCrs(layer.json.spatialReference || root.spatialReference, layer.json.store?.vertexCRS) });
  }
  await mapReady;
  const layer = { kind: 'slpk', name, visible: saved.visible ?? true, archive, root, errors: new Set(), footprint: null, ground: null, area: 0, samples: [], natural: null, shift: null, lift: saved.lift || 0,
    info: () => ['SLPK', 'EPSG:' + list[0].crs.code, archive.source && size(archive.source.size)] };
  layer.model = new ModelLayer(list, root, {
    workerUrl, onFootprint: () => footprintChanged(layer), onStats: showStatus,
    onError: e => { layer.errors.add(e.code || e.message); console.warn('SLPK part:', e); },
  });
  layer.bounds = layer.model.bounds; layer.model.setEnabled(layer.visible);
  for (const l of layer.model.layers) l.visible = saved.parts?.[l.layer.prefix] ?? l.visible;
  layers.push(layer); map.addLayer(layer.model, BEFORE_3D);
  return layer;
}

async function addShape(name, read, saved = {}, epsg = 0) {
  let data;
  try { data = saved.data || await readShapefile(await read(), { epsg, onProgress: p => { opening = t('opening', { name }) + ' ' + Math.round(p * 100) + ' %'; showStatus(); } }); }
  catch (e) {
    if (e.code !== 'SHP_NO_PRJ' && !(e.code === 'CRS' && !epsg)) throw e;
    const layer = { kind: 'crs', name, visible: true, read }; layers.push(layer); return layer;
  }
  await mapReady;
  const shape = new ShapeLayer(data, saved.color || COLORS[colorCount++ % COLORS.length]);
  const layer = { kind: 'shp', name, visible: saved.visible ?? true, shape, data, bounds: shape.bounds,
    info: () => ['SHP', t('count_' + data.kind, { n: num(data.features.length) }), data.crs && (data.crs.label || 'EPSG:' + data.crs.code), data.guessed && t('shpGuessed'), data.noTable && t('shpNoTable')] };
  shape.enabled = layer.visible; layers.push(layer); shape.addTo(map);
  return layer;
}

/** Opens one after another: items as returned by sortFiles(). */
let queue = Promise.resolve();
function addAll(items) {
  return queue = queue.then(async () => {
    const list = await items, added = [], first = !layers.some(l => l.bounds);
    for (const item of list) {
      opening = t('opening', { name: item.name }); showStatus();
      try {
        if (item.kind === 'error') throw item.error;
        added.push(item.kind === 'slpk' ? await addSlpk(item.name, item.open, item.saved) : await addShape(item.name, item.read, item.saved));
      } catch (e) { console.error(e); addError(item.name, explain(e)); }
      renderLayers();
    }
    opening = ''; showStatus(); updateHidden();
    const placed = added.filter(l => l.bounds), v = map.getBounds(), view = [v.getSouthWest().toArray(), v.getNorthEast().toArray()];
    if (first && page?.camera) map.jumpTo(page.camera);
    else if (placed.length && (first || !placed.some(l => overlap(l.bounds, view)))) { // stays where it is if the new layer can be seen
      const models = placed.filter(l => l.kind === 'slpk'); fit(models.length ? models : placed, !first); // shapefiles usually cover much more ground
    }
  }).catch(e => { console.error(e); opening = ''; addError('', explain(e)); showStatus(); });
}
const addFiles = files => { $('errors').replaceChildren(); if (files.length) addAll(sortFiles([...files])); };

function removeLayer(layer) {
  if (current?.owner === layer) closeDetails();
  if (layer.kind === 'slpk') map.removeLayer(layer.model.id);
  if (layer.kind === 'shp') layer.shape.remove();
  layers.splice(layers.indexOf(layer), 1);
  renderLayers(); updateHidden(); updateHeight(); showStatus();
}
function setVisible(layer, on) {
  layer.visible = on;
  if (!on && current?.owner === layer) closeDetails();
  if (layer.kind === 'slpk') { layer.model.setEnabled(on); updateHidden(); showStatus(); } else layer.shape.setEnabled(on);
}

/** Opens addresses: an .slpk, or a .zip with shapefiles. */
async function fromAddress(address, name) {
  let url;
  try { url = new URL(address, location.href); } catch { /* handled below */ }
  name ||= url?.pathname.split('/').pop() || 'SLPK';
  try { name = decodeURIComponent(name); } catch { /* keep as it is */ }
  if (!url || !/^https?:$/.test(url.protocol)) return [{ kind: 'error', name: address, error: { code: 'URL_BAD' } }];
  const source = async () => {
    try { return await openUrl(url.href, (got, total) => { opening = name + ': ' + t('downloading', { p: total ? Math.round(got / total * 100) + ' %' : size(got) }); showStatus(); }); }
    catch (e) { throw Object.assign(new Error(e.message), { code: 'URL' }); }
  };
  if (!/\.zip$/i.test(url.pathname)) return [{ kind: 'slpk', name, open: async () => new SlpkArchive(await source()).open() }];
  try { return await fromZip(await source(), name); } catch (error) { return [{ kind: 'error', name, error }]; }
}
const openAddresses = list => { $('errors').replaceChildren(); return addAll(Promise.all(list.map(a => fromAddress(a))).then(l => l.flat())); };

function fit(list, animate = true) {
  const b = list.filter(l => l.bounds).map(l => l.bounds);
  if (!b.length) return;
  const lat = y => Math.max(-85, Math.min(85, y)), flat = list.every(l => l.kind !== 'slpk');
  const all = [[Math.min(...b.map(x => x[0][0])), lat(Math.min(...b.map(x => x[0][1])))], [Math.max(...b.map(x => x[1][0])), lat(Math.max(...b.map(x => x[1][1])))]];
  const camera = { ...map.cameraForBounds(all, { bearing: flat ? 0 : -20, padding: 40, maxZoom: flat ? 17 : 19 }), pitch: flat ? 0 : 55 };
  // jumpTo, not a zero-length animation: with relief on, that leaves MapLibre's camera stuck at height 0
  if (animate) map.easeTo({ ...camera, duration: 900 }); else map.jumpTo(camera);
}

// ---- panels ----
function button(className, text, title, onclick) { const b = el('button', className, text); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title); b.onclick = onclick; return b; }
function check(text, on, onchange) { const row = el('label', 'check'), box = el('input'); box.type = 'checkbox'; box.setAttribute('aria-label', text); box.checked = on; box.onchange = () => onchange(box.checked); row.append(box, el('span', '', text)); return row; }

const folded = { SLPK: false, SHP: false };
/** Foldable group with every layer of a type, and a box to turn them all on or off. */
function layerGroup(type, list) {
  const group = el('details', 'layer-group'), head = el('summary'), box = el('input'), ul = el('ul', 'layers'), own = list.filter(l => l.kind !== 'crs');
  const on = own.filter(l => l.visible).length;
  group.open = !folded[type]; group.ontoggle = () => { folded[type] = !group.open; };
  box.type = 'checkbox'; box.checked = on > 0; box.indeterminate = on > 0 && on < own.length; box.disabled = !own.length; box.title = t('allOf', { type }); box.setAttribute('aria-label', box.title);
  box.onclick = e => e.stopPropagation(); // does not fold the group
  box.onchange = () => { for (const l of own) if (l.visible !== box.checked) setVisible(l, box.checked); renderLayers(); };
  head.append(box, el('span', '', `${type} (${on === own.length ? list.length : on + '/' + list.length})`));
  ul.append(...list.map(layerRow)); group.append(head, ul); return group;
}
function layerRow(l) {
  const item = el('li', 'layer'), head = el('div', 'layer-head'), { name } = l;
  if (l.kind === 'crs') head.append(el('span', 'layer-name', name));
  else head.append(check(name, l.visible, on => { setVisible(l, on); renderLayers(); }));
  item.classList.toggle('off', !l.visible);
  if (l.kind === 'shp') { const c = el('input', 'swatch'); c.type = 'color'; c.value = l.shape.color; c.title = t('color'); c.setAttribute('aria-label', t('colorOf', { name })); c.oninput = () => l.shape.setColor(c.value); head.append(c); }
  if (l.bounds) head.append(button('icon small', '⌖', t('zoomTo', { name }), () => fit([l])));
  if (!page) head.append(button('icon small', '×', t('removeLayer', { name }), () => removeLayer(l)));
  item.append(head);
  if (l.kind === 'crs') item.append(askCrs(l));
  else if (!page) item.append(el('div', 'layer-info', l.info().filter(Boolean).join(' · ')));
  if (l.kind === 'slpk' && l.model.layers.length > 1) {
    const box = el('div', 'sublayers');
    box.append(...l.model.layers.map(s => check(s.layer.name, s.visible, on => { s.visible = on; l.model.repaint(); }))); item.append(box);
  }
  return item;
}

function renderLayers() {
  const groups = [['SLPK', slpks()], ['SHP', layers.filter(l => l.kind !== 'slpk')]].filter(g => g[1].length);
  const focus = document.activeElement?.closest('#layerList') && document.activeElement.getAttribute('aria-label');
  $('layerList').replaceChildren(...groups.map(g => layerGroup(...g)));
  if (focus) [...$('layerList').querySelectorAll('[aria-label]')].find(e => e.getAttribute('aria-label') === focus)?.focus(); // the list is made again
  const models = slpks(), any = layers.some(l => l.bounds);
  for (const [id, on] of [['layerList', layers.length], ['fit', any], ['export', any && !page], ['empty', !any], ['height', models.length], ['liftLayerRow', models.length > 1]]) $(id).classList.toggle('hidden', !on);
  const old = $('liftLayer').selectedOptions[0]?.layer;
  $('liftLayer').replaceChildren(...models.map(l => Object.assign(new Option(l.name), { layer: l, selected: l === old })));
  showHeight();
}

/** Form for a shapefile that does not say its coordinate system. */
function askCrs(l) {
  const form = el('form', 'ask-crs'), input = el('input'), ok = el('button', 'btn', t('ok'));
  input.type = 'text'; input.inputMode = 'numeric'; input.placeholder = '25830'; input.setAttribute('aria-label', 'EPSG'); input.maxLength = 6; ok.type = 'submit';
  form.append(el('p', 'hint', t('shpAskCrs')), el('span', '', 'EPSG:'), input, ok);
  form.onsubmit = async e => {
    e.preventDefault(); const epsg = +input.value.trim(); $('errors').replaceChildren();
    if (!epsg) return input.focus();
    ok.disabled = true;
    try {
      const added = await addShape(l.name, l.read, {}, epsg); // added at the end: it takes the place of the waiting one
      layers.splice(layers.indexOf(added), 1); layers.splice(layers.indexOf(l), 1, added); fit([added]);
    } catch (err) { console.error(err); addError(l.name, explain(err)); }
    opening = ''; renderLayers(); showStatus();
  };
  return form;
}

const liftTarget = () => $('liftLayer').selectedOptions[0]?.layer;
function showHeight() {
  const l = liftTarget();
  $('heightInfo').textContent = l && l.shift !== null ? t(map.getTerrain() && l.relief !== undefined ? 'heightRelief' : 'heightFlat', { m: (l.shift > 0 ? '+' : '') + num(l.shift) }) : '';
  if (l && document.activeElement !== $('liftValue')) $('liftValue').value = l.lift;
  if (l) $('lift').value = l.lift;
}

// ---- clicked object ----
let current = null, clicks = 0;
function closeDetails() { current?.select(false); current = null; showDetails(null); }
async function onClick(e) {
  const click = ++clicks, found = shapesAt(map, shapes().map(l => l.shape), e.point).map(h => {
    const owner = shapes().find(l => l.shape === h.layer);
    return owner && { owner, order: { point: 0, line: 2, polygon: 3 }[owner.data.kind], layerName: owner.name, index: h.index, attributes: owner.data.attributes(h.index), select: on => h.layer.select(on ? h.index : null) };
  }).filter(Boolean);
  const m = await pickModels(map, e.point), owner = m && slpks().find(l => l.model === m.model);
  if (owner) {
    const attributes = await m.layer.attributes(m.node, m.index);
    found.push({ owner, order: 1, layerName: owner.name, attributes, popup: m.layer.json.popupInfo, select: on => owner.model.select(on ? m : null) });
  }
  if (click !== clicks) return;
  const hits = found.filter(h => layers.includes(h.owner) && h.owner.visible).sort((a, b) => a.order - b.order);
  if (hits.length) showHit(hits, 0); else closeDetails();
}
function showHit(hits, i) {
  current?.select(false); current = hits[i]; current.select(true);
  showDetails(current, hits.map((h, k) => ({ k, text: `${titleOf(h)} (${h.layerName})`, open: () => showHit(hits, k) })).filter(o => o.k !== i));
}

// ---- controls ----
function fillTexts() {
  setLang(prefs.lang);
  $('base').replaceChildren(...bases.map(b => new Option(t(b), b, false, b === prefs.base)));
  renderLayers(); showStatus(); refreshDetails();
}
$('lang').value = prefs.lang; $('buildings').checked = prefs.buildings; $('terrain').checked = prefs.terrain; $('hide').value = prefs.hide;
$('lang').onchange = e => { prefs.lang = e.target.value; save(); fillTexts(); };
$('base').onchange = e => { prefs.base = e.target.value; save(); mapReady.then(() => setBase(map, prefs.base)); };
$('buildings').onchange = e => { prefs.buildings = e.target.checked; save(); mapReady.then(() => setBuildings(map, prefs.buildings)); };
$('terrain').onchange = e => { prefs.terrain = e.target.checked; save(); mapReady.then(applyTerrain); };
$('hide').onchange = e => { prefs.hide = e.target.value; save(); mapReady.then(updateHidden); };
$('liftLayer').onchange = showHeight;
const onLift = e => {
  const l = liftTarget(); if (!l) return;
  l.lift = Number.isFinite(+e.target.value) ? +e.target.value : 0; $('lift').value = l.lift; if (e.target.id === 'lift') $('liftValue').value = l.lift;
  if (l.shift !== null) l.model.setOffset(l.shift + l.lift);
};
$('lift').oninput = onLift; $('liftValue').oninput = onLift;
$('fit').onclick = () => fit(layers.filter(l => l.visible && l.bounds).length ? layers.filter(l => l.visible) : layers);
$('detailsClose').onclick = closeDetails;
$('file').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
const stage = document.querySelector('.stage');
const over = on => { stage.classList.toggle('over', on); $('drop').classList.toggle('over', on); };
if (!page) addEventListener('dragover', e => { e.preventDefault(); over(true); });
addEventListener('dragleave', e => { if (!e.relatedTarget) over(false); });
if (!page) addEventListener('drop', e => { e.preventDefault(); over(false); addFiles(e.dataTransfer.files); });

$('version').textContent = VERSION;
$('sample').onclick = () => openAddresses(['samples/madrid-sample.slpk', 'samples/madrid-barrios.zip']);
$('about').onclick = () => $('aboutDlg').showModal();
setupExport(() => ({
  settings: { base: prefs.base, buildings: prefs.buildings, terrain: prefs.terrain, hide: prefs.hide },
  camera: { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() },
  layers: layers.filter(l => l.kind === 'shp' || (l.kind === 'slpk' && l.archive.entries)).map(l => l.kind === 'shp'
    ? { kind: 'shp', name: l.name, data: l.data, fields: l.data.fields, bytes: l.data.features.length * 200, saved: { visible: l.visible, color: l.shape.color } }
    : { kind: 'slpk', name: l.name, archive: l.archive, root: l.root, parts: l.model.layers.map(p => p.layer), fields: l.model.layers.flatMap(p => p.layer.fields), bytes: l.archive.source.size,
      saved: { visible: l.visible, lift: l.lift, parts: Object.fromEntries(l.model.layers.map(p => [p.layer.prefix, p.visible])) } }),
}));

// In the packaged viewer the worker is inside the page
const workerSource = $('worker-source')?.textContent;
const workerUrl = workerSource ? URL.createObjectURL(new Blob([$('proj4-source').textContent, '\n', workerSource], { type: 'text/javascript' })) : undefined;

setLang(prefs.lang);
const mapReady = startMap();
mapReady.catch(() => {});
fillTexts();
const query = new URLSearchParams(location.search), addresses = [...query.getAll('slpk'), ...query.getAll('shp')];
if (page) openPage(); else if (addresses.length) openAddresses(addresses);

/** Exported page: the layers are inside the page or next to it. */
function openPage() {
  document.title = $('title').textContent = page.title;
  for (const e of [$('drop'), $('sample'), document.querySelector('.privacy')]) e.classList.add('hidden');
  if (local && page.layers.some(l => l.src)) return addError('', explain({ code: 'FOLDER' }));
  const geojson = async get => { let b = await get(); if (isGzip(b)) b = await inflate(b, 'gzip'); return fromGeoJson(JSON.parse(new TextDecoder().decode(b))); };
  const next = async l => { const r = await fetch(l.src); if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { code: 'URL' }); return r.arrayBuffer(); };
  return addAll(Promise.all(page.layers.map(async (l, i) => {
    if (l.kind === 'slpk') return l.src ? (await fromAddress(l.src, l.name)).map(x => ({ ...x, saved: l.saved })) : { kind: 'slpk', name: l.name, saved: l.saved, open: () => new SlpkArchive(new BlobSource(readEmbedded(i))).open() };
    try { return { kind: 'shp', name: l.name, saved: { ...l.saved, data: await geojson(() => l.src ? next(l) : readEmbedded(i).arrayBuffer()) } }; }
    catch (error) { return { kind: 'error', name: l.name, error }; }
  })).then(l => l.flat()));
}

/** For tests from the browser console only. */
export const debug = { get map() { return map; }, layers, get model() { return slpks()[0]?.model; }, addAll, addFiles, openAddresses, setVisible, removeLayer, open: (name, open) => addAll([{ kind: 'slpk', name, open }]) };
