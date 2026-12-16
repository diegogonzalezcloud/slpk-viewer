// details.js · panel with the data of the clicked object. All values are written as plain text: the files are not trusted.
import { getLang, t } from './i18n.js';

const $ = id => document.getElementById(id);
const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e; };
const isLink = v => { try { return new URL(v).protocol === 'https:'; } catch { return false; } };
function link(href, text) { const a = el('a', '', text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; }

const fieldInfo = popup => new Map((popup?.fieldInfos || popup?.popupElements?.find(p => p.type === 'fields')?.fieldInfos || []).map(f => [f.fieldName, f]));

/** Name of an object, from the layer settings or from its usual name fields. */
export function titleOf({ attributes, popup, index }) {
  const byName = new Map(attributes.map(a => [a.name, a])), text = v => v === null || v === undefined ? '' : String(v).trim();
  const own = text(String(popup?.title || '').replace(/\{([^}]+)\}/g, (_, k) => text(byName.get(k)?.value)));
  if (own) return own;
  const named = a => typeof a.value === 'string' && text(a.value);
  for (const test of [/^(name|nombre|nom|nombre_es|label|title|titulo|rotulo)$/i, /^(name|nombre|nom)|(name|nombre|nom)$/i]) { const a = attributes.find(a => test.test(a.name) && named(a)); if (a) return text(a.value); }
  return t('details') + (index === undefined ? '' : ' ' + (index + 1));
}

let shown = null;
/** hit: { layerName, attributes, popup, index }; others: [{ text, open() }] for objects in the same place. */
export function showDetails(hit, others = []) {
  shown = hit && { hit, others }; $('details').classList.toggle('hidden', !hit);
  const body = $('detailsBody'); body.replaceChildren();
  if (!hit) return;
  $('detailsTitle').textContent = titleOf(hit); $('detailsLayer').textContent = hit.layerName;
  const info = fieldInfo(hit.popup), label = a => info.get(a.name)?.label || a.alias;
  const visible = hit.attributes.filter(a => info.get(a.name)?.visible !== false), links = visible.filter(a => isLink(a.value));
  if (links.length) { const box = el('div', 'links'); box.append(...links.map(a => link(a.value, label(a)))); body.append(el('h3', '', t('links')), box); }
  const dl = el('dl', 'attrs'); let empty = 0;
  for (const a of visible) {
    if (a.value === null || a.value === undefined || a.value === '') { empty++; continue; }
    if (isLink(a.value)) continue;
    const value = typeof a.value !== 'number' ? a.value : /OID|Integer/.test(a.type || '') ? String(a.value) : a.value.toLocaleString(getLang(), { maximumFractionDigits: 6 });
    const row = el('div'); row.append(el('dt', '', label(a)), el('dd', '', value)); dl.append(row);
  }
  body.append(dl);
  const note = !dl.children.length && !links.length ? t('noData') : empty ? t('emptyFields', { n: empty }) : '';
  if (note) body.append(el('p', 'hint', note));
  if (others.length) {
    const box = el('div', 'others');
    box.append(...others.map(o => { const b = el('button', 'linkbtn', o.text); b.type = 'button'; b.onclick = o.open; return b; }));
    body.append(el('h3', '', t('alsoHere')), box);
  }
}
export const refreshDetails = () => { if (shown) showDetails(shown.hit, shown.others); };
