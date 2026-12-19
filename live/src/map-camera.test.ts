import { describe, expect, it } from 'vitest';

import { cameraFor, latLonOf, mercatorPixel, metersOf } from './map-camera';
import { View } from './view';

// Stations from one end of the system to the other, as latitude and longitude.
const PLACES: [string, number, number][] = [
  ['Times Sq', 40.75529, -73.987495],
  ['Atlantic Av-Barclays Ctr', 40.684359, -73.977666],
  ['Flushing-Main St', 40.7596, -73.83003],
  ['Coney Island-Stillwell Av', 40.577422, -73.981233],
  ['Wakefield-241 St', 40.903125, -73.85062],
  ['Far Rockaway-Mott Av', 40.603995, -73.755405],
];

describe('latLonOf', () => {
  it('undoes the map projection', () => {
    for (const [, lat, lon] of PLACES) {
      const [x, y] = metersOf(lat, lon);
      const [backLat, backLon] = latLonOf(x, y);
      expect(backLat).toBeCloseTo(lat, 10);
      expect(backLon).toBeCloseTo(lon, 10);
    }
  });
});

describe('cameraFor', () => {
  // Every station near the middle of a phone or desktop screen centered on
  // any other one lands where our view puts it, at street zoom and zoomed
  // all the way out.
  for (const [scale, width, height] of [
    [6, 390, 844],
    [2.2, 1440, 900],
    [0.5, 1440, 900],
    [0.02, 1440, 900],
  ] as const) {
    it(`lines up within a pixel at ${scale} px/m on ${width} by ${height}`, () => {
      for (const [, lat, lon] of PLACES) {
        const [cx, cy] = metersOf(lat, lon);
        const view = new View(cx, cy, scale, width, height);
        const camera = cameraFor(cx, cy, scale);
        // Points at the screen's corners, offset from the place.
        for (const [sx, sy] of [
          [0, 0],
          [width, 0],
          [0, height],
          [width, height],
          [width / 3, height * 0.8],
        ] as const) {
          const [plat, plon] = latLonOf(view.worldX(sx), view.worldY(sy));
          const [mx, my] = mercatorPixel(camera, plat, plon, width, height);
          expect(Math.abs(mx - sx)).toBeLessThan(1);
          expect(Math.abs(my - sy)).toBeLessThan(1);
        }
      }
    });
  }

  it('drifts by many pixels without the stretch, so the stretch is needed', () => {
    const [cx, cy] = metersOf(40.903125, -73.85062);
    const camera = { ...cameraFor(cx, cy, 2.2), stretchX: 1 };
    const view = new View(cx, cy, 2.2, 1440, 900);
    const [plat, plon] = latLonOf(view.worldX(0), view.worldY(0));
    const [mx] = mercatorPixel(camera, plat, plon, 1440, 900);
    expect(Math.abs(mx)).toBeGreaterThan(3);
  });
});
