// Where to point a Web Mercator map (MapLibre) so it lines up with our View.
// Our map is in meters east and south of a point in Manhattan, a flat
// equirectangular projection (project() in build-subway-map.rs); Mercator
// stretches north and south by 1 / cos(latitude). Matching the two at the
// middle of the screen, in place and in scale both ways, leaves under a pixel
// of drift across a screen at any zoom we allow.

/** The projection's origin and scales, as in build-subway-map.rs. */
const ORIGIN_LAT = 40.73;
const ORIGIN_LON = -73.95;
const METERS_PER_DEGREE_LAT = 110_540;
const METERS_PER_DEGREE_LON = 111_320 * Math.cos((ORIGIN_LAT * Math.PI) / 180);
/** MapLibre's world is this many CSS pixels wide at zoom 0. */
const WORLD_PIXELS = 512;

/** Our map meters back to a latitude and longitude, exactly. */
export function latLonOf(x: number, y: number): [number, number] {
  return [ORIGIN_LAT - y / METERS_PER_DEGREE_LAT, ORIGIN_LON + x / METERS_PER_DEGREE_LON];
}

/** Our map meters from a latitude and longitude, as the map was built. */
export function metersOf(lat: number, lon: number): [number, number] {
  return [(lon - ORIGIN_LON) * METERS_PER_DEGREE_LON, (ORIGIN_LAT - lat) * METERS_PER_DEGREE_LAT];
}

export interface Camera {
  lat: number;
  lon: number;
  zoom: number;
  /**
   * How much wider to draw the Mercator map than it renders: the zoom
   * matches north and south, this matches east and west.
   */
  stretchX: number;
}

/** The camera that puts our view's middle and scale on a Mercator map. */
export function cameraFor(cx: number, cy: number, scale: number): Camera {
  const [lat, lon] = latLonOf(cx, cy);
  const cos = Math.cos((lat * Math.PI) / 180);
  // Mercator draws a degree of latitude worldWidth / 360 / cos(lat) pixels
  // tall at that latitude; ours is scale * METERS_PER_DEGREE_LAT.
  const worldWidth = 360 * scale * METERS_PER_DEGREE_LAT * cos;
  const zoom = Math.log2(worldWidth / WORLD_PIXELS);
  const stretchX = (scale * METERS_PER_DEGREE_LON) / (worldWidth / 360);
  return { lat, lon, zoom, stretchX };
}

/**
 * Where a latitude and longitude falls on screen on the Mercator map pointed
 * by `camera` and stretched by it, for a screen `width` by `height`. Used by
 * the tests to measure how far the two maps drift apart.
 */
export function mercatorPixel(
  camera: Camera,
  lat: number,
  lon: number,
  width: number,
  height: number,
): [number, number] {
  const world = WORLD_PIXELS * 2 ** camera.zoom;
  const x = (lon: number): number => (world * lon) / 360;
  const y = (lat: number): number =>
    (-world / (2 * Math.PI)) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  return [
    width / 2 + (x(lon) - x(camera.lon)) * camera.stretchX,
    height / 2 + (y(lat) - y(camera.lat)),
  ];
}
