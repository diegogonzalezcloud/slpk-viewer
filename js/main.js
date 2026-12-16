// main.js · user interface: opens the SLPK, controls the base map and shows the data of the clicked object.
import { BlobSource, SlpkArchive, openUrl } from './slpk/archive.js';
import { openLayers } from './slpk/layer.js';
import { resolveCrs } from './geo.js';
import { BASES, buildStyle, setBase, setBuildings, setHidden, setTerrain } from './map/basemaps.js';
import { refreshBuildings, registerBuildings } from './map/building-tiles.js';
import { ModelLayer } from './map/model-layer.js';
import { readEmbedded, setupExport } from './export/exporter.js';
import { getLang, setLang, t } from './i18n.js';
import { VERSION } from './version.js';

const $ = id => document.getElementById(id);
const PREFS = 'slpk-viewer-prefs';
/** Only in exported pages: { title, settings, view, src }. */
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

let map, model = null, current = null, footprint = null, ground = null, lift = 0, openSeq = 0, hit = null, heightKey = 'heightFlat', heightShift = 0, reliefShift = null, samples = [];

// ---- map ----
function startMap() {
  registerBuildings();
  try { map = new maplibregl.Map({ container: 'map', style: buildStyle(), center: [-3.7, 40.4], zoom: 4, maxPitch: 80, maxZoom: 23, antialias: true, attributionControl: { compact: false } }); }
  catch { setStatus('bad', t('noWebgl')); return Promise.reject(new Error('WebGL')); }
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  const scale = new maplibregl.ScaleControl();
  map.addControl(scale, 'bottom-left');
  map.on('click', onClick);
  map.on('sourcedata', e => { if (e.sourceId === 'terrain' && e.tile) updateHeight(); });
  map.on('idle', () => {
    updateHeight(); refreshBuildings(map);
    if (/NaN/.test(document.querySelector('.maplibregl-ctrl-scale').textContent)) scale._onMove(); // measured before the relief was ready
  });
  return new Promise(r => map.once('style.load', () => { applyBase(); r(); }));
}
function applyBase() {
  setBase(map, prefs.base); setBuildings(map, prefs.buildings); setTerrain(map, prefs.terrain);
  setHidden(map, prefs.hide, footprint); updateHeight();
}

/** Places the model on what is drawn: the relief, or the flat map. The relief is approximate (in cities it includes
 *  part of the buildings), so the whole footprint is compared with it instead of trusting the elevations. */
function updateHeight() {
  if (!model || ground === null) return;
  let shift = -ground; heightKey = 'heightFlat';
  if (map.getTerrain()) {
    if (!map.isSourceLoaded('terrain')) return; // until then MapLibre reports a height of 0
    const base = map.transform.elevation, diffs = [];
    for (const p of samples) { const e = map.queryTerrainElevation(p.lngLat); if (e !== null) diffs.push(e + base - p.low); }
    if (!diffs.length) return;
    diffs.sort((a, b) => a - b);
    shift = diffs[Math.floor((diffs.length - 1) * 0.6)]; heightKey = 'heightRelief';
    if (Math.abs(shift - (reliefShift ?? Infinity)) < 1.5) shift = reliefShift; else reliefShift = shift; // relief detail changes with zoom
  }
  heightShift = shift;
  if (Math.abs(shift + lift - model.offset) > 0.01) model.setOffset(shift + lift);
  showHeight();
}
const showHeight = () => { $('heightInfo').textContent = t(heightKey, { m: (heightShift > 0 ? '+' : '') + num(heightShift) }); };

let footprintTimer = 0, footprintRuns = 0;
function footprintChanged() {
  if (footprintTimer) return;
  footprintTimer = setTimeout(() => {
    footprintTimer = 0; footprintRuns++;
    if (!model) return;
    ground ??= model.footprint.ground();
    footprint = model.footprint.snapshot(); samples = model.footprint.samples();
    setHidden(map, prefs.hide, footprint); updateHeight();
  }, footprintRuns ? 1500 : 150);
}

// ---- opening ----
function fail(e) {
  const m = e?.message || String(e);
  const texts = { LAYER_TYPE: () => t('errType', { type: e.type }), CRS: () => t('errCrs', { crs: e.crs }), EXTENT: () => t('errExtent'), NOT_SLPK: () => t('errNotSlpk'), URL: () => t('errUrl', { msg: m }), URL_BAD: () => t('errUrlBad'), FOLDER: () => t('errFolder') };
  setStatus('bad', texts[e?.code]?.() ?? (m === 'NOT_ZIP' ? t('errNotZip') : t('errAny', { msg: m })));
}
function setStatus(kind, text) { const s = $('status'); s.replaceChildren(); if (text) { const e = document.createElement('span'); e.className = kind; e.textContent = text; s.append(e); } }

function closeModel() {
  if (model && map.getLayer(model.id)) map.removeLayer(model.id);
  model = footprint = ground = hit = current = reliefShift = null; samples = []; lift = 0; $('lift').value = $('liftValue').value = 0;
  clearTimeout(footprintTimer); footprintTimer = footprintRuns = 0;
  setHidden(map, prefs.hide, null); showDetails(null);
  for (const id of ['facts', 'fit', 'export', 'sublayers']) $(id).classList.add('hidden');
  $('heightInfo').textContent = '';
}

/** getResources returns an SlpkArchive or another object with the same methods. */
async function open(name, getResources) {
  const seq = ++openSeq;
  setStatus('', t('opening', { name }));
  try {
    const resources = await getResources();
    const { root, layers } = await openLayers(resources), list = [];
    for (const layer of layers) {
      await layer.loadNode(layer.rootId);
      list.push({ layer, crs: await resolveCrs(layer.json.spatialReference || root.spatialReference, layer.json.store?.vertexCRS) });
    }
    await mapReady;
    if (seq !== openSeq) return;
    const errors = new Set();
    const next = new ModelLayer(list, root, {
      workerUrl, onFootprint: footprintChanged, onStats: showStats,
      onError: e => { errors.add(e.code || e.message); console.warn('SLPK part:', e); },
    });
    closeModel();
    model = next; current = { name, crs: list[0].crs, size: resources.source?.size, errors, archive: resources, root };
    map.addLayer(model);
    $('title').textContent = name; $('empty').classList.add('hidden'); $('fit').classList.remove('hidden');
    $('export').classList.toggle('hidden', !!page || !resources.entries);
    for (const l of model.layers) l.visible = page?.view?.layers?.[l.layer.prefix] ?? l.visible;
    showSublayers();
    if (page?.view) { map.jumpTo(page.view.camera); $('lift').value = $('liftValue').value = lift = page.view.lift; } else fit(false);
  } catch (e) { if (seq === openSeq) { console.error(e); fail(e); } }
}
const openFile = file => open(file.name, () => new SlpkArchive(new BlobSource(file)).open());

function openAddress(address, title) {
  let url;
  try { url = new URL(address, location.href); } catch { /* handled below */ }
  if (!url || !/^https?:$/.test(url.protocol)) return fail({ code: 'URL_BAD' });
  let name = url.pathname.split('/').pop() || 'SLPK';
  try { name = decodeURIComponent(name); } catch { /* keep as it is */ }
  return open(title || name, async () => {
    let source;
    try { source = await openUrl(url.href, (got, total) => setStatus('', t('downloading', { p: total ? Math.round(got / total * 100) + ' %' : size(got) }))); }
    catch (e) { throw Object.assign(new Error(e.message), { code: 'URL' }); }
    return new SlpkArchive(source).open();
  });
}

function fit(animate = true) {
  if (!model) return;
  const camera = { ...map.cameraForBounds(model.bounds, { bearing: -20, padding: 40, maxZoom: 19 }), pitch: 55 };
  // jumpTo, not a zero-length animation: with relief on, that leaves MapLibre's camera stuck at height 0
  if (animate) map.easeTo({ ...camera, duration: 900 }); else map.jumpTo(camera);
}

// ---- panels ----
function showStats(s) {
  if (!current) return;
  if (s.busy) setStatus('', t('loading'));
  else if (s.limited) setStatus('warn', t('limited'));
  else if (s.errors) setStatus('bad', current.errors.has('DRACO') ? t('errDraco') : t('errParts', { n: s.errors }));
  else setStatus('ok', t('ready'));
  const rows = [['objects', num(s.features)], ['triangles', num(s.triangles)], ['crs', 'EPSG:' + current.crs.code], current.size && ['size', size(current.size)], ['memory', size(s.bytes)]].filter(Boolean);
  $('facts').replaceChildren(...rows.flatMap(([k, v]) => { const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = t(k); b.textContent = v; return [a, b]; }));
  $('facts').classList.toggle('hidden', !!page);
}

function showSublayers() {
  $('sublayers').classList.toggle('hidden', model.layers.length < 2);
  $('sublayerList').replaceChildren(...model.layers.map(l => {
    const row = document.createElement('label'), box = document.createElement('input'), text = document.createElement('span');
    row.className = 'check'; box.type = 'checkbox'; box.checked = l.visible; text.textContent = l.layer.name;
    box.onchange = () => { l.visible = box.checked; model.repaint(); };
    row.append(box, text); return row;
  }));
}

async function onClick(e) {
  const m = model;
  if (!m) return;
  const found = await m.pick(e.point);
  if (model !== m) return;
  m.select(found); hit = found;
  if (!found) return showDetails(null);
  const attributes = await found.layer.attributes(found.node, found.index);
  if (hit === found) showDetails({ layer: found.layer, attributes });
}

const isLink = v => { try { return new URL(v).protocol === 'https:'; } catch { return false; } };
function link(href, text) { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = text; return a; }

/** All values are written as plain text: the content of an SLPK is not trusted. */
let shownDetails = null;
function showDetails(d) {
  shownDetails = d; $('details').classList.toggle('hidden', !d);
  const body = $('detailsBody'); body.replaceChildren();
  if (!d) return;
  const byName = new Map(d.attributes.map(a => [a.name, a])), popup = d.layer.json.popupInfo;
  const title = String(popup?.title || '').replace(/\{([^}]+)\}/g, (_, k) => byName.get(k)?.value ?? '').trim();
  $('detailsTitle').textContent = title || byName.get('NAME')?.value || byName.get('Name')?.value || t('details');
  const info = new Map((popup?.fieldInfos || popup?.popupElements?.find(p => p.type === 'fields')?.fieldInfos || []).map(f => [f.fieldName, f]));
  const shown = d.attributes.filter(a => info.get(a.name)?.visible !== false), label = a => info.get(a.name)?.label || a.alias;
  const links = shown.filter(a => isLink(a.value));
  if (links.length) {
    const h = document.createElement('h3'), box = document.createElement('div');
    h.textContent = t('links'); box.className = 'links'; box.append(...links.map(a => link(a.value, label(a)))); body.append(h, box);
  }
  const dl = document.createElement('dl'); dl.className = 'attrs'; let empty = 0;
  for (const a of shown) {
    if (a.value === null || a.value === '') { empty++; continue; }
    if (isLink(a.value)) continue;
    const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label(a);
    if (typeof a.value === 'number') dd.textContent = /OID|Integer/.test(a.type || '') ? String(a.value) : a.value.toLocaleString(getLang(), { maximumFractionDigits: 6 });
    else dd.textContent = a.value;
    row.append(dt, dd); dl.append(row);
  }
  body.append(dl);
  const note = !dl.children.length && !links.length ? t('noData') : empty ? t('emptyFields', { n: empty }) : '';
  if (note) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = note; body.append(p); }
}

// ---- controls ----
function fillTexts() {
  setLang(prefs.lang);
  $('base').replaceChildren(...bases.map(b => new Option(t(b), b, false, b === prefs.base)));
  if (model) { showStats(model.stats()); if (ground !== null) showHeight(); }
  if (shownDetails) showDetails(shownDetails);
}
$('lang').value = prefs.lang; $('buildings').checked = prefs.buildings; $('terrain').checked = prefs.terrain; $('hide').value = prefs.hide;
$('lang').onchange = e => { prefs.lang = e.target.value; save(); fillTexts(); };
$('base').onchange = e => { prefs.base = e.target.value; save(); mapReady.then(() => setBase(map, prefs.base)); };
$('buildings').onchange = e => { prefs.buildings = e.target.checked; save(); mapReady.then(() => setBuildings(map, prefs.buildings)); };
$('terrain').onchange = e => { prefs.terrain = e.target.checked; save(); mapReady.then(() => { setTerrain(map, prefs.terrain); updateHeight(); }); };
$('hide').onchange = e => { prefs.hide = e.target.value; save(); mapReady.then(() => setHidden(map, prefs.hide, footprint)); };
const onLift = e => { lift = Number.isFinite(+e.target.value) ? +e.target.value : 0; $('lift').value = lift; if (e.target.id === 'lift') $('liftValue').value = lift; updateHeight(); };
$('lift').oninput = onLift; $('liftValue').oninput = onLift;
$('fit').onclick = () => fit();
$('detailsClose').onclick = () => { model?.select(null); hit = null; showDetails(null); };
$('file').onchange = e => { const f = e.target.files[0]; if (f) openFile(f); e.target.value = ''; };
const stage = document.querySelector('.stage');
const over = on => { stage.classList.toggle('over', on); $('drop').classList.toggle('over', on); };
if (!page) addEventListener('dragover', e => { e.preventDefault(); over(true); });
addEventListener('dragleave', e => { if (!e.relatedTarget) over(false); });
if (!page) addEventListener('drop', e => { e.preventDefault(); over(false); const f = e.dataTransfer.files[0]; if (f) openFile(f); });

$('version').textContent = VERSION;
$('sample').onclick = () => openAddress('samples/madrid-sample.slpk');
$('about').onclick = () => $('aboutDlg').showModal();
setupExport(() => model && {
  name: current.name, archive: current.archive, root: current.root, layers: model.layers.map(l => l.layer),
  settings: { base: prefs.base, buildings: prefs.buildings, terrain: prefs.terrain, hide: prefs.hide },
  view: { camera: { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }, lift, layers: Object.fromEntries(model.layers.map(l => [l.layer.prefix, l.visible])) },
});

// In the packaged viewer the worker is inside the page
const workerSource = $('worker-source')?.textContent;
const workerUrl = workerSource ? URL.createObjectURL(new Blob([$('proj4-source').textContent, '\n', workerSource], { type: 'text/javascript' })) : undefined;

fillTexts();
const mapReady = startMap();
mapReady.catch(() => {});
const param = new URLSearchParams(location.search).get('slpk');
if (page) {
  document.title = $('title').textContent = page.title; $('drop').classList.add('hidden'); $('sample').classList.add('hidden'); document.querySelector('.privacy').classList.add('hidden');
  if (!page.src) open(page.title, () => new SlpkArchive(new BlobSource(readEmbedded())).open());
  else if (local) fail({ code: 'FOLDER' });
  else openAddress(page.src, page.title);
} else if (param) openAddress(param);

/** For tests from the browser console only. */
export const debug = { get map() { return map; }, get model() { return model; }, get footprint() { return footprint; }, get ground() { return ground; }, open, openAddress };
