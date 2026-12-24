// A real map under the hand-drawn lines: OpenFreeMap's streets or New York
// State's aerial photos, drawn by MapLibre. MapLibre loads as its own chunk the
// first time one is picked, never takes input itself, and is pointed from our
// View every frame the view moves, drawing in the same frame as our canvas.

import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';

import { cameraFor } from './map-camera';
import type { View } from './view';

export type RealMap = 'streets' | 'satellite';

// OpenFreeMap's light gray and dark styles (docs/DECISIONS.md).
const STREETS_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
const STREETS_DARK = 'https://tiles.openfreemap.org/styles/dark';

// NYS ITS's 2024 orthoimagery, about 30 cm a pixel over the city, over the
// USGS's public domain imagery where the state's flight stops.
const SATELLITE: StyleSpecification = {
  version: 8,
  sources: {
    usgs: {
      type: 'raster',
      tiles: [
        'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 16,
    },
    nys: {
      type: 'raster',
      tiles: ['https://orthos.its.ny.gov/arcgis/rest/services/wms/2024/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 19,
    },
  },
  layers: [
    { id: 'usgs', type: 'raster', source: 'usgs' },
    { id: 'nys', type: 'raster', source: 'nys' },
  ],
};

/** The credit each map needs while it shows, as text and links. */
export const CREDITS: Record<RealMap, [string, string][]> = {
  streets: [
    ['OpenFreeMap', 'https://openfreemap.org'],
    ['© OpenMapTiles', 'https://www.openmaptiles.org/'],
    ['© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright'],
  ],
  satellite: [
    ['NYS ITS Geospatial Services', 'https://gis.ny.gov/orthoimagery'],
    [
      'USGS The National Map',
      'https://www.usgs.gov/programs/national-geospatial-program/national-map',
    ],
  ],
};

function styleOf(kind: RealMap, dark: boolean): string | StyleSpecification {
  if (kind === 'satellite') return SATELLITE;
  return dark ? STREETS_DARK : STREETS_LIGHT;
}

export class BaseMap {
  private map: MapLibreMap | null = null;
  private loading: Promise<MapLibreMap> | null = null;
  private style: string | StyleSpecification | null = null;
  private kind: RealMap | null = null;
  private dark = false;
  // The camera last drawn, so a still view costs MapLibre nothing.
  private drawn = '';

  /**
   * `ready` is told when MapLibre has loaded, to draw a frame; `failed` when
   * MapLibre or the map's style cannot load.
   */
  constructor(
    private readonly host: HTMLElement,
    private readonly reducedMotion: MediaQueryList,
    private readonly ready: () => void,
    private readonly failed: () => void,
  ) {}

  /** Shows a real map, loading MapLibre the first time. */
  show(kind: RealMap, dark: boolean): void {
    this.kind = kind;
    this.dark = dark;
    this.host.hidden = false;
    this.drawn = '';
    void this.load().then(
      (map) => {
        this.restyle(map);
        this.ready();
      },
      () => {
        this.fail();
      },
    );
  }

  /** Hides the real map; MapLibre stays loaded for a quick switch back. */
  hide(): void {
    this.kind = null;
    this.host.hidden = true;
  }

  /** Points the map at our view, drawing now if the view moved. */
  follow(view: View, dark: boolean): void {
    const map = this.map;
    if (!map || !this.kind) return;
    if (dark !== this.dark) {
      this.dark = dark;
      this.restyle(map);
    }
    const key = `${view.cx},${view.cy},${view.scale},${view.width},${view.height}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const camera = cameraFor(view.cx, view.cy, view.scale);
    // Mercator's zoom matches north and south; the stretch matches east and
    // west, so tracks sit on their streets across the whole system.
    this.host.style.transform = `scaleX(${camera.stretchX})`;
    map.jumpTo({ center: [camera.lon, camera.lat], zoom: camera.zoom });
    // Drawn now, not on MapLibre's next frame, so the map never trails the
    // lines while panning or following a train.
    map.redraw();
  }

  private restyle(map: MapLibreMap): void {
    if (!this.kind) return;
    const style = styleOf(this.kind, this.dark);
    if (style === this.style) return;
    this.style = style;
    map.setStyle(style);
    this.drawn = '';
  }

  private load(): Promise<MapLibreMap> {
    this.loading ??= import('maplibre-gl').then(({ Map }) => {
      const map = new Map({
        container: this.host,
        style: { version: 8, sources: {}, layers: [] },
        interactive: false,
        attributionControl: false,
        renderWorldCopies: false,
        // Tiles asked for mid-zoom still arrive, to stand in until the new ones do.
        cancelPendingTileRequestsWhileZooming: false,
        maxZoom: 22,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        fadeDuration: this.reducedMotion.matches ? 0 : 300,
      });
      map.on('error', (event) => {
        // A missing tile is ordinary; a style that will not load means
        // there is no map to show.
        if (!('tile' in event) && !map.isStyleLoaded()) this.fail();
      });
      this.map = map;
      // With ?debug, as main.ts does, for checking the two maps line up.
      if (new URLSearchParams(location.search).has('debug')) {
        Object.assign(window, { liveBaseMap: map });
      }
      return map;
    });
    return this.loading;
  }

  private fail(): void {
    this.style = null;
    this.hide();
    this.failed();
  }
}
