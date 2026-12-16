// files.js · sorts the files chosen by the user into layers: .slpk packages, and shapefiles (loose files or inside a .zip).
import { BlobSource, SlpkArchive } from './slpk/archive.js';

const MAX_SHP = 400 * 2 ** 20;
const PARTS = ['shp', 'dbf', 'prj', 'cpg'];
const split = path => { const name = path.split('/').pop(), dot = name.lastIndexOf('.'); return [path.slice(0, path.length - name.length) + (dot > 0 ? name.slice(0, dot) : name), dot > 0 ? name.slice(dot + 1).toLowerCase() : '']; };
const error = (code, name) => Object.assign(new Error(code), { code, name });

/** Returns [{ kind: 'slpk', name, open() } | { kind: 'shp', name, read() } | { kind: 'error', name, error }]. */
export async function sortFiles(files) {
  const out = [], groups = new Map(), loose = [];
  for (const file of files) {
    const [base, ext] = split(file.name);
    if (ext === 'slpk') out.push({ kind: 'slpk', name: file.name, open: () => new SlpkArchive(new BlobSource(file)).open() });
    else if (ext === 'zip') try { out.push(...await fromZip(new BlobSource(file), file.name)); } catch (e) { out.push({ kind: 'error', name: file.name, error: e }); }
    else if (PARTS.includes(ext)) { const key = base.toLowerCase(); if (!groups.has(key)) groups.set(key, { name: base }); groups.get(key)[ext] = file; }
    else if (!['shx', 'sbn', 'sbx', 'xml', 'qix', 'qmd', 'qpj', 'fix', 'ain', 'aih'].includes(ext)) loose.push(file.name);
  }
  for (const g of groups.values()) {
    if (!g.shp) out.push({ kind: 'error', name: g.name, error: error('SHP_MISSING') });
    else out.push({ kind: 'shp', name: g.name, read: () => load(g, ext => g[ext].size, ext => g[ext].arrayBuffer()) });
  }
  for (const name of loose) out.push({ kind: 'error', name, error: error('FILE_TYPE') });
  return out;
}

/** Layers inside a .zip: every shapefile, or the package itself if it is an SLPK with another extension. */
export async function fromZip(source, name) {
  const zip = await new SlpkArchive(source).open(), groups = new Map();
  for (const path of zip.entries.keys()) {
    const [base, ext] = split(path), key = base.toLowerCase();
    if (!PARTS.includes(ext) || /(^|\/)(__MACOSX\/|\._)/.test(path)) continue;
    if (!groups.has(key)) groups.set(key, {});
    const g = groups.get(key); g[ext] = path; if (ext === 'shp') g.name = base.split('/').pop();
  }
  const shapes = [...groups.values()].filter(g => g.shp);
  if (shapes.length) return shapes.map(g => ({ kind: 'shp', name: g.name, read: () => load(g, ext => zip.entries.get(g[ext]).usize, ext => zip.bytes(g[ext])) }));
  if (zip.find('3dSceneLayer', ['.json.gz', '.json'])) return [{ kind: 'slpk', name, open: async () => zip }];
  throw error('ZIP_EMPTY');
}

async function load(parts, size, bytes) {
  const out = {};
  for (const ext of PARTS) if (parts[ext]) {
    if (size(ext) > MAX_SHP) throw error('SHP_BIG');
    out[ext] = await bytes(ext);
  }
  return out;
}
