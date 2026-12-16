// exporter.js · "Export" window. Creates a single HTML with the model inside, or a ZIP folder (viewer + SLPK) to upload
// to a web hosting. Both use the packaged viewer made by tools/build.mjs.
import { t } from '../i18n.js';
import { repack } from './repack.js';
import { ZipBuilder, crcOfBlob, crc32 } from './zip.js';

const $ = id => document.getElementById(id);
const MB = 2 ** 20, HTML_ADVISED = 50 * MB, HTML_MAX = 250 * MB, PART = 6 * MB; // PART is a multiple of 3: no padding inside
const size = b => b > 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : Math.max(0.1, b / MB).toFixed(1) + ' MB';
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** getState() returns { name, archive, root, layers, settings, view } of the open model. */
export function setupExport(getState) {
  let state = null, busy = false;
  const format = () => document.querySelector('input[name=exFormat]:checked').value;

  $('export').onclick = () => {
    state = getState(); if (!state) return;
    $('exTitle').value = state.name.replace(/\.slpk$/i, '');
    const names = new Map(state.layers.flatMap(l => l.fields.map(f => [f.name, f.alias])));
    $('exFields').replaceChildren(...[...names].map(([name, alias]) => {
      const row = document.createElement('label'), box = document.createElement('input'), text = document.createElement('span');
      row.className = 'check'; box.type = 'checkbox'; box.checked = true; box.value = name; text.textContent = alias; row.append(box, text); return row;
    }));
    const bytes = state.archive.source.size, html = document.querySelector('input[name=exFormat][value=html]');
    html.disabled = bytes > HTML_MAX;
    document.querySelector(`input[name=exFormat][value=${bytes > HTML_ADVISED ? 'folder' : 'html'}]`).checked = true;
    $('exColors').checked = true; message('', ''); refresh(); $('exportDlg').showModal();
  };
  const refresh = () => {
    const bytes = state?.archive.source.size || 0;
    $('exFormatInfo').textContent = format() === 'folder' ? t('exFolderInfo') : bytes > HTML_ADVISED ? t('exHtmlHeavy', { s: size(bytes * 1.34) }) : t('exHtmlInfo');
    $('exHtmlMax').classList.toggle('hidden', bytes <= HTML_MAX); $('exHtmlMax').textContent = t('exHtmlMax', { s: size(HTML_MAX) });
  };
  for (const r of document.querySelectorAll('input[name=exFormat]')) r.onchange = refresh;
  const all = on => { for (const b of $('exFields').querySelectorAll('input')) b.checked = on; };
  $('exAll').onclick = () => all(true); $('exNone').onclick = () => all(false);
  const message = (kind, text) => { $('exStatus').className = 'status ' + kind; $('exStatus').textContent = text; };
  $('exCancel').onclick = () => $('exportDlg').close();
  $('exportDlg').addEventListener('cancel', e => { if (busy) e.preventDefault(); });

  $('exGo').onclick = async () => {
    if (busy) return;
    busy = true; $('exGo').disabled = $('exCancel').disabled = true;
    try {
      const boxes = [...$('exFields').querySelectorAll('input')], title = $('exTitle').value.trim() || 'SLPK', kind = format();
      const options = { exclude: new Set(boxes.filter(b => !b.checked).map(b => b.value)), removeColors: !$('exColors').checked };
      const file = await buildExport(state, { ...options, title, kind, keepView: $('exView').checked, onProgress: p => message('', t('exWorking', { p: Math.round(p * 100) })) });
      const name = (title.normalize('NFD').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 80) || 'model') + (kind === 'html' ? '.html' : '.zip');
      const a = document.createElement('a'), url = URL.createObjectURL(file);
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      message('ok', t(kind === 'html' ? 'exDoneHtml' : 'exDoneFolder', { name, s: size(file.size) }));
    } catch (e) { console.error(e); message('bad', t('exError', { msg: e.message })); }
    busy = false; $('exGo').disabled = $('exCancel').disabled = false;
  };
}

/** Returns the HTML or the ZIP as a Blob. */
export async function buildExport(state, { kind, title, exclude, removeColors, keepView = true, onProgress = () => {} }) {
  const r = await fetch(new URL('../../packaged/viewer.html', import.meta.url));
  if (!r.ok) throw new Error('packaged/viewer.html: HTTP ' + r.status);
  const template = await r.text(), mark = '<!--VIEWER-DATA-->', cut = template.indexOf(mark);
  if (cut < 0) throw new Error('packaged/viewer.html is damaged');
  const slpk = await repack(state.archive, state.root, state.layers, { exclude, removeColors, onProgress: p => onProgress(p * 0.6) });
  const config = { title, settings: state.settings, view: keepView ? state.view : null, src: kind === 'html' ? null : 'model.slpk' };
  // "<" is escaped so no value can close the script tag
  const parts = [template.slice(0, cut).replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(title)}</title>`), `<script type="application/json" id="viewer-config">${JSON.stringify(config).replace(/</g, '\\u003c')}</script>\n`];
  const tail = template.slice(cut + mark.length);

  if (kind === 'html') {
    for (let o = 0; o < slpk.size; o += PART) {
      parts.push('<script type="text/plain" class="slpk-part">', await base64(slpk.slice(o, o + PART)), '</script>\n');
      onProgress(0.6 + 0.4 * Math.min(1, (o + PART) / slpk.size));
    }
    return new Blob([...parts, tail], { type: 'text/html' });
  }
  let read = 0;
  const crc = await crcOfBlob(slpk, n => { read += n; onProgress(0.6 + 0.4 * read / slpk.size); });
  const zip = new ZipBuilder(), index = new TextEncoder().encode(parts.join('') + tail);
  zip.add('index.html', index, crc32(index)); zip.add('model.slpk', slpk, crc);
  return zip.finish();
}

const base64 = blob => new Promise((resolve, reject) => {
  const f = new FileReader();
  f.onload = () => resolve(f.result.slice(f.result.indexOf(',') + 1)); f.onerror = () => reject(f.error); f.readAsDataURL(blob);
});

/** In an exported page: the model stored in the page, as a Blob. */
export function readEmbedded() {
  const parts = [];
  for (const s of document.querySelectorAll('script.slpk-part')) {
    const text = s.textContent; s.remove();
    if (Uint8Array.fromBase64) { parts.push(Uint8Array.fromBase64(text)); continue; }
    const bin = atob(text), b = new Uint8Array(bin.length);
    for (let i = 0; i < b.length; i++) b[i] = bin.charCodeAt(i);
    parts.push(b);
  }
  return new Blob(parts);
}
