// basemaps.js · 2D bases, 3D buildings and terrain. Same providers as OUBG/OUS (MapLibre, no API keys).
// All of them live in one style; hidden layers do not download tiles.
import { buildingTiles, hideBuildings } from './building-tiles.js';

const FONT = ['Noto Sans Regular'];
const OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
export const PLAIN = '#e9ecef';
const PALETTE = {
  dark: { bg: '#15171a', water: '#1d3446', landcover: '#1a1d20', landuse: '#1b1e21', park: '#1b261f', roadMinor: '#2e3238', roadCasing: '#121416', roadMajor: '#4a5058', building: '#2a2e34', extrude: '#5a6068', label: '#9aa0a6', place: '#c9cdd2', halo: '#15171a', boundary: '#4a4f57' },
  light: { bg: '#eef0f2', water: '#b4cfe4', landcover: '#e5e8e9', landuse: '#e8eaeb', park: '#d6e8d4', roadMinor: '#ffffff', roadCasing: '#d0d4d8', roadMajor: '#fbfbfb', building: '#d7dce0', extrude: '#c3cad0', label: '#4a545c', place: '#2c3338', halo: '#ffffff', boundary: '#9aa3ab' },
};

/** Where other layers go: shapefiles under BEFORE_2D, models under BEFORE_3D. */
export const BEFORE_2D = 'buildings-3d', BEFORE_3D = 'models-end';

/** Options of the "2D map" selector. */
export const BASES = ['osm', 'light', 'dark', 'satellite', 'topo', 'none'];
const EXTRUDE = { osm: '#d8d4cc', light: PALETTE.light.extrude, dark: PALETTE.dark.extrude, satellite: '#d0d0d0', topo: '#d8d4cc', none: '#cfd5da' };

function vectorLayers(name, c) {
  const minor = ['in', ['get', 'class'], ['literal', ['minor', 'service', 'path', 'track']]];
  const major = ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]];
  const width = (...s) => ['interpolate', ['linear'], ['zoom'], ...s];
  const l = (id, type, sourceLayer, paint, more = {}) => ({ id: `${name}-${id}`, type, source: 'openfreemap', 'source-layer': sourceLayer, paint, ...more, layout: { ...more.layout, visibility: 'none' } });
  const text = { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1 };
  return [
    { id: `${name}-background`, type: 'background', layout: { visibility: 'none' }, paint: { 'background-color': c.bg } },
    l('landcover', 'fill', 'landcover', { 'fill-color': c.landcover, 'fill-opacity': 0.7 }),
    l('landuse', 'fill', 'landuse', { 'fill-color': c.landuse, 'fill-opacity': 0.6 }),
    l('park', 'fill', 'park', { 'fill-color': c.park, 'fill-opacity': 0.7 }),
    l('water', 'fill', 'water', { 'fill-color': c.water }),
    l('waterway', 'line', 'waterway', { 'line-color': c.water, 'line-width': width(10, 0.5, 18, 6) }),
    l('boundary', 'line', 'boundary', { 'line-color': c.boundary, 'line-dasharray': [3, 2], 'line-width': 1 }, { filter: ['<=', ['get', 'admin_level'], 4] }),
    l('road-casing', 'line', 'transportation', { 'line-color': c.roadCasing, 'line-width': width(10, 1.5, 18, 12) }, { filter: major }),
    l('road-minor', 'line', 'transportation', { 'line-color': c.roadMinor, 'line-width': width(12, 0.4, 18, 5) }, { filter: minor }),
    l('road-major', 'line', 'transportation', { 'line-color': c.roadMajor, 'line-width': width(10, 0.8, 18, 9) }, { filter: major }),
    l('rail', 'line', 'transportation', { 'line-color': c.boundary, 'line-width': 1, 'line-dasharray': [2, 2] }, { filter: ['==', ['get', 'class'], 'rail'] }),
    l('building', 'fill', 'building', { 'fill-color': c.building }, { minzoom: 13 }),
    l('road-labels', 'symbol', 'transportation_name', text, { minzoom: 15, layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11 } }),
    l('water-labels', 'symbol', 'water_name', text, { layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 12 } }),
    l('place-labels', 'symbol', 'place', { ...text, 'text-color': c.place, 'text-halo-width': 1.4 }, { layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': ['match', ['get', 'class'], ['city'], 16, ['town'], 14, 12] } }),
  ];
}

const raster = (tiles, attribution, maxzoom = 19) => ({ type: 'raster', tiles: [tiles], tileSize: 256, maxzoom, attribution });
const esri = s => `https://server.arcgisonline.com/ArcGIS/rest/services/${s}/MapServer/tile/{z}/{y}/{x}`;
const EMPTY = { type: 'FeatureCollection', features: [] };

export function buildStyle() {
  const hidden = { visibility: 'none' };
  return {
    version: 8, transition: { duration: 0, delay: 0 }, // over the relief, MapLibre would keep the half-changed colours
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      osm: raster('https://tile.openstreetmap.org/{z}/{x}/{y}.png', OSM),
      satellite: raster(esri('World_Imagery'), 'Imagery: Esri, Maxar, Earthstar Geographics'),
      topo: raster(esri('World_Topo_Map'), 'Map: Esri, HERE, Garmin, FAO, NOAA, USGS, OpenStreetMap contributors'),
      openfreemap: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: `OpenFreeMap © OpenMapTiles ${OSM}` },
      buildings: { type: 'vector', tiles: buildingTiles, minzoom: 14, maxzoom: 14, attribution: `OpenFreeMap © OpenMapTiles ${OSM}` },
      terrain: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 15, attribution: 'Elevation: Mapzen Terrain Tiles (AWS)' },
      footprint: { type: 'geojson', data: EMPTY },
    },
    layers: [
      { id: 'plain', type: 'background', paint: { 'background-color': PLAIN } },
      ...['osm', 'satellite', 'topo'].map(id => ({ id: `${id}-raster`, type: 'raster', source: id, layout: hidden })),
      ...vectorLayers('light', PALETTE.light), ...vectorLayers('dark', PALETTE.dark),
      { id: 'footprint-cover', type: 'fill', source: 'footprint', layout: hidden, paint: { 'fill-color': PLAIN, 'fill-antialias': false } },
      { id: 'buildings-3d', type: 'fill-extrusion', source: 'buildings', 'source-layer': 'building', minzoom: 14, layout: hidden,
        filter: ['!=', ['get', 'hide_3d'], true],
        paint: {
          'fill-extrusion-color': EXTRUDE.osm,
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], ['get', 'height'], 6],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
        } },
      { id: 'models-end', type: 'background', layout: hidden },
    ],
  };
}

const show = (map, id, on) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');

export function setBase(map, base) {
  for (const l of map.getStyle().layers) {
    const name = l.id.split('-')[0];
    if (['osm', 'satellite', 'topo', 'light', 'dark'].includes(name)) show(map, l.id, name === base);
  }
  map.setPaintProperty('buildings-3d', 'fill-extrusion-color', EXTRUDE[base]);
  map.setPaintProperty('footprint-cover', 'fill-color', base === 'dark' ? '#24282d' : PLAIN);
}
export const setBuildings = (map, on) => show(map, 'buildings-3d', on);
export const setTerrain = (map, on) => map.setTerrain(on ? { source: 'terrain', exaggeration: 1 } : null);

/** mode: 'none' | '2d' | '3d' | 'both'. Hides that part of the base inside the model footprint. */
export function setHidden(map, mode, footprint) {
  map.getSource('footprint').setData(footprint?.area.coordinates.length ? { type: 'Feature', properties: {}, geometry: footprint.area } : EMPTY);
  show(map, 'footprint-cover', mode === '2d' || mode === 'both');
  hideBuildings(map, (mode === '3d' || mode === 'both') && footprint ? footprint.covers : null);
}
