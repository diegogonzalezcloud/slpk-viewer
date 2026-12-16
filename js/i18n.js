// i18n.js · English (default) and Spanish texts.
const DICT = {
  en: {
    tagline: 'Esri scene layers on a map · your files stay in your browser',
    model: 'Model', drop: 'Drop an .slpk file here or click to choose', opening: 'Opening {name}…', downloading: 'Downloading… {p}',
    objects: 'Objects in view', triangles: 'Triangles in view', crs: 'Coordinate system', size: 'File size', memory: 'Graphics memory', loading: 'Loading detail…', ready: 'Ready', limited: 'This model is too heavy to show everything at once. Zoom in to see the rest.', sublayers: 'Layers',
    base: 'Base map', base2d: '2D map', osm: 'OpenStreetMap', light: 'Streets, light', dark: 'Streets, dark', satellite: 'Satellite (Esri)', topo: 'Topographic (Esri)', none: 'None',
    buildings: '3D buildings (OpenStreetMap)', terrain: 'Terrain relief',
    hide: 'Base map under the model', hideNone: 'Show everything', hide2d: 'Hide 2D', hide3d: 'Hide 3D', hideBoth: 'Hide 2D and 3D',
    height: 'Model height', heightFlat: 'Resting on the flat map ({m} m).', heightRelief: 'Adjusted to the relief ({m} m from its real elevation).', adjust: 'Adjust (m)',
    fit: 'Go to model', details: 'Object', links: 'Links', emptyFields: '{n} empty fields not shown', noData: 'This object has no data.', empty: 'Open an SLPK to see it on the map',
    sample: 'Try the sample model', aboutSpec: 'SLPK is an open format by Esri:', aboutSpecLink: 'I3S / SLPK specification',
    about: 'About', close: 'Close', all: 'all', noneOf: 'none', errFolder: 'This folder has to be uploaded to a web hosting (GitHub Pages, Netlify…). It cannot be opened with a double click.',
    export: 'Export to HTML', exHead: 'Export to HTML', exTitle: 'Title', exFormat: 'Format', exHtml: 'One HTML file with the model inside', exFolder: 'Folder for a web hosting (.zip)',
    exHtmlInfo: 'Opens with a double click, and can be sent or uploaded anywhere. The map needs an internet connection.', exHtmlHeavy: 'This model is heavy: the HTML will take about {s} and will be slow to open. The folder is a better choice.', exHtmlMax: 'Not available above {s}.',
    exFolderInfo: 'The viewer with the SLPK next to it. Unzip it and upload it to GitHub Pages, Netlify or any web hosting. Heavy models are downloaded in parts as needed.',
    exView: 'Start with the current view (otherwise, with the whole model)', exData: 'Data included', exDataInfo: 'Attributes left out are removed from the file, not just hidden.', exColors: 'Keep the colours and textures of the model',
    exWarning: 'Anyone who has the exported file can see and extract the model and all the data included in it.', exGo: 'Export', exWorking: 'Exporting… {p} %', exDoneHtml: 'Done: {name} ({s}). Double click it to open it.', exDoneFolder: 'Done: {name} ({s}). Unzip it and upload the folder to your web hosting.', exError: 'The export failed: {msg}',
    aboutWhat: 'Shows Esri scene layer packages (SLPK) on a map, in the browser, with no ArcGIS account and nothing to install. It also exports them to a web page you can share.', aboutBy: 'Developed by', aboutWith: 'with Claude Code.', aboutCode: 'Source code',
    aboutPrivacy: 'Privacy', aboutPrivacyText: 'Your SLPK is read in this browser and is not uploaded. Only the map, and the definition of uncommon coordinate systems (epsg.io), are downloaded from the internet; those services see the area you are looking at.',
    aboutLicences: 'Licences', aboutLicencesText: 'MIT. Uses MapLibre GL JS, three.js and proj4js. Maps: OpenStreetMap contributors, OpenFreeMap, OpenMapTiles, Esri and Mapzen Terrain Tiles.',
    aboutAsIs: 'This app is provided "as is", without warranty of any kind. It is not an official Autodesk or Esri solution. It is provided for demonstration purposes only, and any professional use is at the user\'s own responsibility.',
    errNotZip: 'This file is not a valid SLPK package.', errNotSlpk: 'No scene layer was found inside this file.', errType: 'This SLPK contains a "{type}" layer, which is not supported. Supported: 3D object, integrated mesh and building layers.',
    errCrs: 'The coordinate system of this SLPK (EPSG {crs}) is not recognised, so it cannot be placed on the map.', errExtent: 'This SLPK does not say where it is located.', errUrl: 'The SLPK could not be downloaded. The other website may not allow it (CORS) or the address may be wrong. ({msg})', errUrlBad: 'Only http(s) addresses or files next to the viewer can be opened.',
    errAny: 'The SLPK could not be opened: {msg}', errDraco: 'Part of this SLPK only has Draco-compressed geometry, which is not supported yet.', errParts: '{n} parts could not be read.', noWebgl: 'This browser cannot show 3D maps (WebGL2 is required).',
  },
  es: {
    tagline: 'Capas de escena de Esri sobre un mapa · tus archivos no salen del navegador',
    model: 'Modelo', drop: 'Arrastra un archivo .slpk o haz clic para elegirlo', opening: 'Abriendo {name}…', downloading: 'Descargando… {p}',
    objects: 'Objetos a la vista', triangles: 'Triángulos a la vista', crs: 'Sistema de coordenadas', size: 'Tamaño del archivo', memory: 'Memoria gráfica', loading: 'Cargando detalle…', ready: 'Listo', limited: 'El modelo pesa demasiado para verlo entero de una vez. Acércate para ver el resto.', sublayers: 'Capas',
    base: 'Mapa base', base2d: 'Mapa 2D', osm: 'OpenStreetMap', light: 'Calles, claro', dark: 'Calles, oscuro', satellite: 'Satélite (Esri)', topo: 'Topográfico (Esri)', none: 'Ninguno',
    buildings: 'Edificios 3D (OpenStreetMap)', terrain: 'Relieve del terreno',
    hide: 'Mapa base bajo el modelo', hideNone: 'Mostrar todo', hide2d: 'Ocultar 2D', hide3d: 'Ocultar 3D', hideBoth: 'Ocultar 2D y 3D',
    height: 'Altura del modelo', heightFlat: 'Apoyado sobre el mapa plano ({m} m).', heightRelief: 'Ajustado al relieve ({m} m respecto a su cota real).', adjust: 'Ajuste (m)',
    fit: 'Ir al modelo', details: 'Objeto', links: 'Enlaces', emptyFields: '{n} campos vacíos sin mostrar', noData: 'Este objeto no tiene datos.', empty: 'Abre un SLPK para verlo sobre el mapa',
    sample: 'Probar el modelo de ejemplo', aboutSpec: 'SLPK es un formato abierto de Esri:', aboutSpecLink: 'especificación I3S / SLPK',
    about: 'Acerca de', close: 'Cerrar', all: 'todos', noneOf: 'ninguno', errFolder: 'Esta carpeta hay que subirla a un alojamiento web (GitHub Pages, Netlify…). No se puede abrir con doble clic.',
    export: 'Exportar a HTML', exHead: 'Exportar a HTML', exTitle: 'Título', exFormat: 'Formato', exHtml: 'Un solo archivo HTML con el modelo dentro', exFolder: 'Carpeta para un alojamiento web (.zip)',
    exHtmlInfo: 'Se abre con doble clic y se puede enviar o subir a cualquier sitio. El mapa necesita conexión a internet.', exHtmlHeavy: 'Este modelo es pesado: el HTML ocupará unos {s} y tardará en abrirse. Es mejor la carpeta.', exHtmlMax: 'No disponible por encima de {s}.',
    exFolderInfo: 'El visor con el SLPK al lado. Descomprímela y súbela a GitHub Pages, Netlify o cualquier alojamiento web. Los modelos pesados se descargan por partes, según hace falta.',
    exView: 'Empezar con la vista actual (si no, con el modelo entero)', exData: 'Datos incluidos', exDataInfo: 'Los atributos que quites se eliminan del archivo, no solo se ocultan.', exColors: 'Mantener los colores y texturas del modelo',
    exWarning: 'Quien tenga el archivo exportado puede ver y extraer el modelo y todos los datos que incluye.', exGo: 'Exportar', exWorking: 'Exportando… {p} %', exDoneHtml: 'Listo: {name} ({s}). Ábrelo con doble clic.', exDoneFolder: 'Listo: {name} ({s}). Descomprímelo y sube la carpeta a tu alojamiento web.', exError: 'No se ha podido exportar: {msg}',
    aboutWhat: 'Muestra paquetes de capas de escena de Esri (SLPK) sobre un mapa, en el navegador, sin cuenta de ArcGIS y sin instalar nada. También los exporta a una página web para compartirlos.', aboutBy: 'Desarrollada por', aboutWith: 'con Claude Code.', aboutCode: 'Código fuente',
    aboutPrivacy: 'Privacidad', aboutPrivacyText: 'Tu SLPK se lee en este navegador y no se sube a ningún sitio. Solo se descargan de internet el mapa y la definición de los sistemas de coordenadas poco comunes (epsg.io); esos servicios ven la zona que estás mirando.',
    aboutLicences: 'Licencias', aboutLicencesText: 'MIT. Usa MapLibre GL JS, three.js y proj4js. Mapas: colaboradores de OpenStreetMap, OpenFreeMap, OpenMapTiles, Esri y Mapzen Terrain Tiles.',
    aboutAsIs: 'Esta app se proporciona "tal cual" (as is), sin garantía de ningún tipo. No es una solución oficial de Autodesk ni de Esri. Se entrega con fines demostrativos y su uso profesional queda bajo la responsabilidad del usuario.',
    errNotZip: 'Este archivo no es un paquete SLPK válido.', errNotSlpk: 'No se ha encontrado una capa de escena en este archivo.', errType: 'Este SLPK contiene una capa de tipo «{type}», que no está admitida. Se admiten objetos 3D, mallas integradas y capas de edificio.',
    errCrs: 'No se reconoce el sistema de coordenadas de este SLPK (EPSG {crs}), así que no se puede situar en el mapa.', errExtent: 'Este SLPK no indica dónde está situado.', errUrl: 'No se ha podido descargar el SLPK. Puede que la otra web no lo permita (CORS) o que la dirección sea incorrecta. ({msg})', errUrlBad: 'Solo se pueden abrir direcciones http(s) o archivos que estén junto al visor.',
    errAny: 'No se ha podido abrir el SLPK: {msg}', errDraco: 'Parte de este SLPK solo tiene geometría comprimida con Draco, que todavía no está admitida.', errParts: 'No se han podido leer {n} partes.', noWebgl: 'Este navegador no puede mostrar mapas 3D (hace falta WebGL2).',
  },
};
let lang = 'en';
export const getLang = () => lang;
export const t = (key, vars = {}) => (DICT[lang][key] ?? DICT.en[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
export function setLang(l) {
  lang = DICT[l] ? l : 'en'; document.documentElement.lang = lang;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
}
