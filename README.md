# SLPK Viewer

A client-side web application that shows **Esri scene layer packages (SLPK)** on a **2D and 3D map**, and exports them to **a web page you can share**. No ArcGIS account, no server and nothing to install.

The SLPK is processed in the browser and is not uploaded.

**[Open SLPK Viewer →](https://diegogonzalezcloud.github.io/slpk-viewer/)** · [Open it with the sample model](https://diegogonzalezcloud.github.io/slpk-viewer/?slpk=samples/madrid-sample.slpk) · [See an exported page](https://diegogonzalezcloud.github.io/slpk-viewer/examples/madrid.html)

![SLPK Viewer with the sample model of Madrid and the data of one building](docs/images/app.jpg)

*Versión en español [más abajo](#en-español).*

## How it works

1. Drop an `.slpk` file on the page, or try the sample model.
2. The model is placed on the map, in its real position.
3. Choose the base map and what to hide under the model.
4. Click any object to see its data.
5. Export the result to HTML and share it.

## The SLPK format

SLPK is the file version of I3S (Indexed 3D Scene Layers), an open specification maintained by Esri and also an OGC Community Standard. This viewer is written from that specification:

- **[Esri I3S / SLPK specification](https://github.com/Esri/i3s-spec)**
- [OGC I3S Community Standard](https://www.ogc.org/publications/standard/i3s/)

| Content | Supported |
|---|---|
| 3D object and integrated mesh layers | Yes |
| Building scene layers, with their sublayers | Yes |
| I3S 1.6 and 1.7 structures | Yes |
| Attributes, and JPG or PNG textures | Yes |
| Levels of detail | Yes, loaded as you move |
| Point and point cloud layers | No |
| Geometry stored only with Draco compression | No |

## Base map

Choose OpenStreetMap, light or dark streets, satellite, topographic or no map, with or without 3D buildings and terrain relief.

The base map usually has its own version of what you are modelling. The viewer calculates the footprint of the SLPK and can hide the 2D map, the 3D buildings or both, only under the model.

![The same view showing everything, and hiding the base map under the model](docs/images/base-map.jpg)

*Left: show everything. Right: hide 2D and 3D under the model.*

![Model on the dark map](docs/images/dark.jpg)

## Export to HTML

![Export window](docs/images/export.jpg)

| Format | Use it for |
|---|---|
| **One HTML file** | Light models. The model is inside the file: it opens with a double click and can be sent or uploaded anywhere. Up to 250 MB, advised below 50 MB. |
| **Folder for a web hosting** | Heavy models. A ZIP with the viewer and the SLPK next to it, ready for GitHub Pages, Netlify or any web hosting. The model is downloaded in parts, as needed. |

You choose the title, the starting view and which attributes to include. Attributes left out are **removed from the file**, not just hidden. Colours can be removed too.

> Anyone who has the exported file can see and extract the model and all the data included in it.

![Exported page](docs/images/exported-page.jpg)

## Features

- Opens heavy files: only the parts needed for the current view are read.
- Automatic height adjustment to the terrain relief, with a manual correction.
- Opens an SLPK from a link: `?slpk=https://example.com/model.slpk`. The other website must allow it (CORS) and support partial downloads (HTTP Range).
- English and Spanish.

## Limitations

- The relief is approximate. Adjusting the model to it only changes the view, not the data.
- Layer styles that colour objects by the value of an attribute are not applied.
- Very heavy models are not shown whole at once: zoom in to see the rest.
- The base maps need an internet connection. OpenStreetMap does not serve local files, so an HTML opened with a double click uses the light streets map instead.
- Checked in Chromium-based browsers (Edge), with files generated from a real model and with one public Esri layer. SLPK files from other programs may have differences not seen yet.

## Privacy

The SLPK stays in the browser. The map services (OpenStreetMap, OpenFreeMap, Esri and AWS) receive the area you are looking at, as in any web map. If the coordinate system is uncommon, its definition is requested from epsg.io. There are no analytics or cookies; the map options are remembered in your browser.

## Run it locally

Node.js is needed only for the local server.

```bash
node tools/serve.mjs
```

Then open `http://localhost:8790`. On Windows you can double-click `Open SLPK Viewer.cmd` instead. Opening `index.html` directly does not work.

After changing `index.html`, `css/` or `js/`, rebuild the viewer used by the exported pages:

```bash
npm install
npm run build
```

## Repository layout

```text
slpk-viewer/
├── index.html            # Application page
├── css/                  # Styles
├── js/
│   ├── main.js           # Page logic
│   ├── i18n.js           # English and Spanish texts
│   ├── geo.js            # Coordinate systems
│   ├── slpk/             # SLPK reader
│   ├── worker/           # Geometry decoding in the background
│   ├── map/              # Model, footprint and base maps
│   └── export/           # HTML and folder export
├── packaged/             # Viewer in one file, used by the export
├── samples/              # Sample SLPK
├── examples/             # Example of an exported page
├── tools/                # Local server, build and test files
├── vendor/               # MapLibre GL JS, three.js and proj4js
└── docs/images/          # Screenshots
```

## En español

Aplicación web que muestra **paquetes de capas de escena de Esri (SLPK)** sobre un mapa 2D y 3D y los exporta a una página web para compartirlos. Funciona en el navegador, sin cuenta de ArcGIS, y el archivo no se sube a ningún sitio.

- Arrastra un `.slpk` o prueba el modelo de ejemplo, y pulsa un objeto para ver sus datos.
- Elige el mapa base y si se oculta en 2D, en 3D o en ambos bajo el modelo.
- Exporta a **un solo HTML**, que se abre con doble clic, o a una **carpeta** para un alojamiento web si el modelo es pesado.
- Los atributos que quites al exportar se eliminan del archivo. Quien tenga la página exportada puede extraer todo lo que incluye.

El formato SLPK está descrito en la [especificación I3S / SLPK de Esri](https://github.com/Esri/i3s-spec). La app está en español e inglés.

## Licence

Released under the [MIT licence](LICENSE).

This app is provided "as is", without warranty of any kind. It is not an official Autodesk or Esri solution. It is provided for demonstration purposes only, and any professional use is at the user's own responsibility.

| Component | Licence |
|---|---|
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | BSD-3-Clause |
| [three.js](https://github.com/mrdoob/three.js) | MIT |
| [proj4js](https://github.com/proj4js/proj4js) | MIT |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) data, also used for the sample model | ODbL |
| [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org) maps | See their terms |
| Esri satellite and topographic maps | [Esri terms of use](https://www.esri.com/en-us/legal/terms/full-master-agreement) |
| [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | See their [attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |

## Author

**Diego González Pascual** · [LinkedIn](https://www.linkedin.com/in/diegogonzalezpascual/)
