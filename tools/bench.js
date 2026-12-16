// bench.js · development helper. In the browser console: await import('/tools/bench.js')
// Measures the real cost of a frame (GPU included), which also works when the tab is in the background.
import { debug as d } from '/js/main.js';
window.d = d;
window.madrid = async () => {
  const { RestSource } = await import('/js/slpk/archive.js');
  return d.open('Madrid', () => new RestSource('https://tiles-eu1.arcgis.com/UrtTdLP2PYSxwtI6/arcgis/rest/services/MODELADO_3D_MADRID/SceneServer/layers/0'));
};
/** Waits until the model has nothing left to load. */
window.settle = async (max = 25000) => {
  const t = performance.now(); let calm = 0, last = 0;
  while (performance.now() - t < max && calm < 6) { d.map.triggerRepaint(); if (performance.now() - last > 300) { last = performance.now(); d.map.redraw(); } await new Promise(r => setTimeout(r, 200)); calm = d.model && d.model.busy === 0 && d.model.loading === 0 && d.map.areTilesLoaded() ? calm + 1 : 0; }
  return Math.round(performance.now() - t);
};
window.bench = (n = 15) => {
  const m = d.map, gl = m.painter.context.gl, px = new Uint8Array(4), layers = d.model.layers;
  const run = () => { const t = performance.now(); for (let i = 0; i < n; i++) { m.redraw(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return +((performance.now() - t) / n).toFixed(1); };
  run(); const msFrame = run(), on = layers.map(l => l.visible);
  layers.forEach(l => { l.visible = false; }); run(); const msMapOnly = run(); layers.forEach((l, i) => { l.visible = on[i]; }); run();
  const s = d.model.stats();
  return { msFrame, msMapOnly, triangles: Math.round(s.triangles), objects: s.features, nodes: s.nodes, loadedNodes: s.loadedNodes, MB: Math.round(s.bytes / 2 ** 20), errors: s.errors };
};
