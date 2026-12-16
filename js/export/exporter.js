// exporter.js · "Export" window. Creates a single HTML with the layers inside, or a ZIP folder (viewer + layers) to upload
// to a web hosting. Both use the packaged viewer made by tools/build.mjs.
import { t } from '../i18n.js';
import { toGeoJson } from '../shp/shapefile.js';
import { gzip, repack } from './repack.js';
import { ZipBuilder, crcOfBlob, crc32 } from './zip.js';

const $ = id => document.getElementById(id);
const MB = 2 ** 20, HTML_ADVISED = 50 * MB, HTML_MAX = 250 * MB, PART = 6 * MB; // PART is a multiple of 3: no padding inside
const size = b => b > 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : Math.max(0.1, b / MB).toFixed(1) + ' MB';
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** getState() returns { settings, camera, layers: [{ kind, name, fields, bytes, saved, ... }] }. */
export function setupExport(getState) {
  let state = null, busy = false;
  const format = () => document.querySelector('input[name=exFormat]:checked').value;

  $('export').onclick = () => {
    state = getState(); if (!state.layers.length) return;
    $('exTitle').value = state.layers[0].name.replace(/\.slpk$/i, '');
    const check = (text, value) => {
      const row = document.createElement('label'), box = document.createElement('input'), span = document.createElement('span');
      row.className = 'check'; box.type = 'checkbox'; box.checked = true; box.value = value; span.textContent = text; row.append(box, span); return row;
    };
    $('exFields').replaceChildren(...state.layers.flatMap((l, i) => { // a box for the layer, and under it one for each attribute
      const head = document.createElement('h4'), group = document.createElement('div'), row = check(l.name, i), box = row.firstChild;
      head.append(row); group.className = 'group'; group.dataset.layer = i; box.className = 'use-layer';
      group.append(...[...new Map(l.fields.map(f => [f.name, f.alias]))].map(([name, alias]) => check(alias, name)));
      box.onchange = () => { group.classList.toggle('off', !box.checked); choose(); };
      return [head, group];
    }));
    $('exColors').checked = true; $('exColors').parentElement.classList.toggle('hidden', state.layers.every(l => l.kind !== 'slpk'));
    message('', ''); choose(); $('exportDlg').showModal();
  };
  const used = () => [...$('exFields').querySelectorAll('.use-layer')].filter(b => b.checked).map(b => +b.value);
  const total = () => used().reduce((s, i) => s + state.layers[i].bytes, 0);
  const choose = () => { // proposes a format for the size of the chosen layers
    const bytes = total(); document.querySelector('input[name=exFormat][value=html]').disabled = bytes > HTML_MAX;
    document.querySelector(`input[name=exFormat][value=${bytes > HTML_ADVISED ? 'folder' : 'html'}]`).checked = true; refresh();
  };
  const refresh = () => {
    const bytes = state ? total() : 0;
    $('exFormatInfo').textContent = format() === 'folder' ? t('exFolderInfo') : bytes > HTML_ADVISED ? t('exHtmlHeavy', { s: size(bytes * 1.34) }) : t('exHtmlInfo');
    $('exHtmlMax').classList.toggle('hidden', bytes <= HTML_MAX); $('exHtmlMax').textContent = t('exHtmlMax', { s: size(HTML_MAX) });
  };
  for (const r of document.querySelectorAll('input[name=exFormat]')) r.onchange = refresh;
  const all = on => { for (const b of $('exFields').querySelectorAll('.group input')) b.checked = on; };
  $('exAll').onclick = () => all(true); $('exNone').onclick = () => all(false);
  const message = (kind, text) => { $('exStatus').className = 'status ' + kind; $('exStatus').textContent = text; };
  $('exCancel').onclick = () => $('exportDlg').close();
  $('exportDlg').addEventListener('cancel', e => { if (busy) e.preventDefault(); });

  $('exGo').onclick = async () => {
    if (busy) return;
    busy = true; $('exGo').disabled = $('exCancel').disabled = true;
    try {
      const title = $('exTitle').value.trim() || 'SLPK', kind = format();
      const layers = used().map(i => ({ ...state.layers[i], exclude: new Set([...$('exFields').querySelectorAll(`.group[data-layer="${i}"] input`)].filter(b => !b.checked).map(b => b.value)) }));
      if (!layers.length) throw new Error(t('exNoLayers'));
      const file = await buildExport({ ...state, layers }, { removeColors: !$('exColors').checked, title, kind, keepView: $('exView').checked, onProgress: p => message('', t('exWorking', { p: Math.round(p * 100) })) });
      const name = (title.normalize('NFD').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 80) || 'model') + (kind === 'html' ? '.html' : '.zip');
      const a = document.createElement('a'), url = URL.createObjectURL(file);
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      message('ok', t(kind === 'html' ? 'exDoneHtml' : 'exDoneFolder', { name, s: size(file.size) }));
    } catch (e) { console.error(e); message('bad', t('exError', { msg: e.message })); }
    busy = false; $('exGo').disabled = $('exCancel').disabled = false;
  };
}

/** Returns the HTML or the ZIP as a Blob. Each layer of the state has an "exclude" set with the attributes to leave out. */
export async function buildExport(state, { kind, title, removeColors, keepView = true, onProgress = () => {} }) {
  const r = await fetch(new URL('../../packaged/viewer.html', import.meta.url));
  if (!r.ok) throw new Error('packaged/viewer.html: HTTP ' + r.status);
  const template = await r.text(), mark = '<!--VIEWER-DATA-->', cut = template.indexOf(mark);
  if (cut < 0) throw new Error('packaged/viewer.html is damaged');
  const { layers } = state, files = [], sum = layers.reduce((s, l) => s + l.bytes, 0) || 1; let before = 0;
  for (const l of layers) {
    files.push(l.kind === 'slpk' ? await repack(l.archive, l.root, l.parts, { exclude: l.exclude, removeColors, onProgress: p => onProgress(0.6 * (before + p * l.bytes) / sum) })
      : new Blob([await gzip(JSON.stringify(toGeoJson(l.data, l.exclude)))]));
    before += l.bytes;
  }
  const sources = layers.map((l, i) => `layer-${i + 1}.` + (l.kind === 'slpk' ? 'slpk' : 'geojson.gz')), weight = files.reduce((s, f) => s + f.size, 0);
  const config = { title, settings: state.settings, camera: keepView ? state.camera : null, layers: layers.map((l, i) => ({ kind: l.kind, name: l.name, saved: l.saved, src: kind === 'html' ? null : sources[i] })) };
  // "<" is escaped so no value can close the script tag
  const parts = [template.slice(0, cut).replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(title)}</title>`), `<script type="application/json" id="viewer-config">${JSON.stringify(config).replace(/</g, '\\u003c')}</script>\n`];
  const tail = template.slice(cut + mark.length);

  let done = 0;
  if (kind === 'html') {
    for (const [i, file] of files.entries()) for (let o = 0; o < file.size; o += PART) {
      const part = file.slice(o, o + PART);
      parts.push(`<script type="text/plain" class="layer-part" data-layer="${i}">`, await base64(part), '</script>\n');
      done += part.size; onProgress(0.6 + 0.4 * done / weight);
    }
    return new Blob([...parts, tail], { type: 'text/html' });
  }
  const zip = new ZipBuilder(), index = new TextEncoder().encode(parts.join('') + tail);
  zip.add('index.html', index, crc32(index));
  for (const [i, file] of files.entries()) zip.add(sources[i], file, await crcOfBlob(file, n => { done += n; onProgress(0.6 + 0.4 * done / weight); }));
  return zip.finish();
}

const base64 = blob => new Promise((resolve, reject) => {
  const f = new FileReader();
  f.onload = () => resolve(f.result.slice(f.result.indexOf(',') + 1)); f.onerror = () => reject(f.error); f.readAsDataURL(blob);
});

/** In an exported page: a layer stored in the page, as a Blob. */
export function readEmbedded(layer) {
  const parts = [];
  for (const s of document.querySelectorAll(`script.layer-part[data-layer="${+layer}"]`)) {
    const text = s.textContent; s.remove();
    if (Uint8Array.fromBase64) { parts.push(Uint8Array.fromBase64(text)); continue; }
    const bin = atob(text), b = new Uint8Array(bin.length);
    for (let i = 0; i < b.length; i++) b[i] = bin.charCodeAt(i);
    parts.push(b);
  }
  return new Blob(parts);
}
