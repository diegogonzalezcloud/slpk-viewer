// shape-layer.js · draws a shapefile on the map: areas and lines on the ground, points always visible.
import { BEFORE_2D } from './basemaps.js';

export const COLORS = ['#e6007e', '#ff7a00', '#7b3ff2', '#00a67d', '#d62828', '#0057d9'];
let count = 0;

export class ShapeLayer {
  /** data: result of readShapefile() or fromGeoJson(). */
  constructor(data, color) {
    this.data = data; this.color = color; this.id = 'shp' + ++count; this.enabled = true; this.ids = []; this.selected = null;
    const [x0, y0, x1, y1] = data.bounds; this.bounds = [[x0, y0], [x1, y1]];
  }

  addTo(map) {
    this.map = map;
    map.addSource(this.id, { type: 'geojson', data: { type: 'FeatureCollection', features: this.data.features }, tolerance: 0.2 });
    const add = (name, type, paint, before) => { const id = `${this.id}-${name}`; map.addLayer({ id, type, source: this.id, paint, ...(type === 'line' ? { layout: { 'line-join': 'round', 'line-cap': 'round' } } : {}) }, before); this.ids.push(id); };
    const on = (yes, no) => ['case', ['boolean', ['feature-state', 'selected'], false], yes, no];
    if (this.data.kind === 'point') add('point', 'circle', { 'circle-color': this.color, 'circle-radius': on(8, 5.5), 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 });
    if (this.data.kind === 'polygon') add('fill', 'fill', { 'fill-color': this.color, 'fill-opacity': on(0.45, 0.12), 'fill-antialias': false }, BEFORE_2D);
    if (this.data.kind !== 'point') add('line', 'line', { 'line-color': this.color, 'line-width': on(5, this.data.kind === 'line' ? 3 : 2) }, BEFORE_2D);
    this.setEnabled(this.enabled);
  }
  remove() { for (const id of this.ids) this.map.removeLayer(id); if (this.map?.getSource(this.id)) this.map.removeSource(this.id); this.ids = []; }

  setColor(color) { this.color = color; for (const id of this.ids) { const type = id.endsWith('point') ? 'circle' : id.endsWith('fill') ? 'fill' : 'line'; this.map.setPaintProperty(id, type + '-color', color); } }
  setEnabled(on) { this.enabled = on; for (const id of this.ids) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }
  select(index) {
    if (this.selected !== null) this.map.setFeatureState({ source: this.id, id: this.selected }, { selected: false });
    this.selected = index;
    if (index !== null) this.map.setFeatureState({ source: this.id, id: index }, { selected: true });
    this.map.terrain?.sourceCache.freeRtt(); // the ground drawn on the relief is kept as an image: ask for a new one
  }
}

/** Objects of the given layers near a screen point, from top to bottom: [{ layer, index }]. */
export function shapesAt(map, layers, point) {
  const byId = new Map(layers.filter(l => l.enabled).flatMap(l => l.ids.map(id => [id, l]))), seen = new Set(), out = [];
  if (!byId.size) return out;
  const around = [[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]], exact = [...byId.keys()].filter(id => id.endsWith('fill')), near = [...byId.keys()].filter(id => !id.endsWith('fill') && byId.get(id).data.kind !== 'polygon');
  for (const f of [...(near.length ? map.queryRenderedFeatures(around, { layers: near }) : []), ...(exact.length ? map.queryRenderedFeatures(point, { layers: exact }) : [])]) {
    const key = f.source + '/' + f.id;
    if (!seen.has(key)) { seen.add(key); out.push({ layer: byId.get(f.layer.id), index: f.id }); }
  }
  return out;
}
