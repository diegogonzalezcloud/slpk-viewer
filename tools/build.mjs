// build.mjs · makes packaged/viewer.html: the whole viewer in one file, used by the "Export" button.
//   npm install && npm run build      run it again after any change in index.html, css/ or js/
//   npm run check                     tells if packaged/viewer.html is out of date
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const inline = s => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const replace = (html, what, by) => { if (html.split(what).length !== 2) throw new Error('Not found once: ' + what); return html.replace(what, () => by); };

const bundle = await build({
  entryPoints: [path.join(root, 'js/main.js')], bundle: true, minify: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8', legalComments: 'inline',
  alias: { three: path.join(root, 'vendor/three/build/three.module.js') }, define: { 'import.meta.url': 'document.baseURI' },
});
const worker = await build({ entryPoints: [path.join(root, 'js/worker/decode.js')], minify: true, write: false, charset: 'utf8' });
const licences = [['three.js', 'vendor/three/LICENSE'], ['MapLibre GL JS', 'vendor/maplibre/license.txt'], ['proj4js', 'vendor/misc/proj4.LICENSE.md'], ['SLPK Viewer', 'LICENSE']].map(([n, f]) => `${n}\n${read(f)}`).join('\n\n');

let html = read('index.html');
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '').replace(/<!--SEO-->\n.*?<!--\/SEO-->\n/s, '').replace(/<script type="importmap">.*?<\/script>\n/s, '');
html = replace(html, '<link rel="stylesheet" href="vendor/maplibre/maplibre-gl.css">', `<style>${read('vendor/maplibre/maplibre-gl.css')}</style>`);
html = replace(html, '<link rel="stylesheet" href="css/app.css">', `<style>${read('css/app.css')}</style>`);
html = replace(html, '<script src="vendor/misc/proj4.js"></script>', `<!--VIEWER-DATA-->\n<script type="text/plain" id="licences">${inline(licences)}</script>\n<script id="proj4-source">${inline(read('vendor/misc/proj4.js'))}</script>\n<script type="text/plain" id="worker-source">${inline(worker.outputFiles[0].text)}</script>`);
html = replace(html, '<script src="vendor/maplibre/maplibre-gl.js"></script>', `<script>${inline(read('vendor/maplibre/maplibre-gl.js').replace(/\/\/# sourceMappingURL.*$/m, ''))}</script>`);
html = replace(html, '<script type="module" src="js/main.js"></script>', `<script>${inline(bundle.outputFiles[0].text)}</script>`);

const out = path.join(root, 'packaged/viewer.html');
if (process.argv.includes('--check')) {
  const same = fs.existsSync(out) && fs.readFileSync(out, 'utf8') === html;
  console.log(same ? 'packaged/viewer.html is up to date' : 'packaged/viewer.html is out of date: run "npm run build"');
  process.exit(same ? 0 : 1);
}
fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, html);
console.log(`packaged/viewer.html ${(html.length / 1e6).toFixed(2)} MB`);
