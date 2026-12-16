// geo.js · coordinate systems. Everything is drawn in Web Mercator (EPSG:3857). proj4 is a global.

const R = 6378137, RAD = Math.PI / 180;
export const EARTH = 2 * Math.PI * R;
const BUILTIN = {
  27700: '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs',
  4230: '+proj=longlat +ellps=intl +towgs84=-131,-100.3,-163.4,-1.244,-0.02,-1.144,9.39 +no_defs', // ED50, values for Spain
  2157: '+proj=tmerc +lat_0=53.5 +lon_0=-8 +k=0.99982 +x_0=600000 +y_0=750000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
};
const GEOGRAPHIC = new Set([4326, 4258, 4269, 4979, 4490]);

export const lonLatToMerc = (lon, lat) => [lon * RAD * R, Math.log(Math.tan(Math.PI / 4 + Math.max(-85.05, Math.min(85.05, lat)) * RAD / 2)) * R];
export const mercToLonLat = (x, y) => [x / R / RAD, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / RAD];

async function definition(code) {
  if (BUILTIN[code]) return BUILTIN[code];
  const m = String(code).match(/^(258|326|327)(\d{2})$/);
  if (m) return `+proj=utm +zone=${+m[2]} ${m[1] === '327' ? '+south ' : ''}${m[1] === '258' ? '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0' : '+datum=WGS84'} +units=m +no_defs`;
  if (/^230(29|30|31)$/.test(code)) return BUILTIN[4230].replace('longlat', 'utm +zone=' + String(code).slice(3)).replace('+no_defs', '+units=m +no_defs');
  const key = 'slpk-viewer-epsg-' + code;
  let def = null;
  try { def = localStorage.getItem(key); } catch { /* storage may be blocked */ }
  if (def) return def;
  try { // only the code number is sent
    const r = await fetch(`https://epsg.io/${code}.proj4`);
    if (r.ok) def = (await r.text()).trim();
  } catch { /* offline */ }
  if (!def?.startsWith('+')) return null;
  try { localStorage.setItem(key, def); } catch { /* ignore */ }
  return def;
}

/** Describes the coordinate system of an I3S layer: kind 'merc', 'geo' or 'proj' plus a converter to Web Mercator. */
export async function resolveCrs(sr, fallbackUri) {
  let code = +(sr?.latestWkid || sr?.wkid || /(\d+)\s*$/.exec(fallbackUri || '')?.[1] || 0);
  if (code === 102100 || code === 102113 || code === 900913) code = 3857;
  if (code === 3857) return { kind: 'merc', code, toMerc: (x, y) => [x, y], toLonLat: mercToLonLat };
  if (GEOGRAPHIC.has(code)) return { kind: 'geo', code, toMerc: lonLatToMerc, toLonLat: (x, y) => [x, y] };
  let def = code ? await definition(code) : null;
  if (!def && sr?.wkt) def = sr.wkt;
  if (!def) throw Object.assign(new Error('CRS'), { code: 'CRS', crs: code || '?' });
  let conv;
  try { conv = proj4(def, '+proj=longlat +datum=WGS84 +no_defs'); } catch { throw Object.assign(new Error('CRS'), { code: 'CRS', crs: code || '?' }); }
  return { kind: 'proj', code, def, toMerc: (x, y) => { const p = conv.forward([x, y]); return lonLatToMerc(p[0], p[1]); }, toLonLat: (x, y) => conv.forward([x, y]) };
}

/** Metres per unit of the layer heights. */
export function heightUnit(layer) {
  const u = String(layer.heightModelInfo?.heightUnit || 'meter').toLowerCase();
  return /us-foot|us_foot|foot_us/.test(u) ? 1200 / 3937 : /foot|feet/.test(u) ? 0.3048 : 1;
}
