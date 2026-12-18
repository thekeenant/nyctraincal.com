// Where the map is, kept in the page's link (#map=x,y,zoom&stop=ID), so a
// refresh or a shared link opens the same view and stop.

export interface Place {
  /** The view's middle in meters and its zoom, if the link has them. */
  view: { x: number; y: number; scale: number } | null;
  /** The open stop's id, if any. */
  stop: string | null;
}

/** Reads a link's hash; `#stop=ID` alone, as older links have, works too. */
export function readPlace(hash: string): Place {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const parts = (params.get('map') ?? '').split(',').map(Number);
  const [x, y, scale] = parts;
  const view =
    parts.length === 3 &&
    x !== undefined &&
    y !== undefined &&
    scale !== undefined &&
    parts.every(Number.isFinite) &&
    scale > 0
      ? { x, y, scale }
      : null;
  const stop = params.get('stop');
  return { view, stop: stop === '' ? null : stop };
}

/** The hash for a place: meters to the decimeter, zoom to 4 figures. */
export function placeHash(place: Place): string {
  const parts: string[] = [];
  if (place.view) {
    const { x, y, scale } = place.view;
    parts.push(`map=${x.toFixed(1)},${y.toFixed(1)},${scale.toPrecision(4)}`);
  }
  if (place.stop) parts.push(`stop=${encodeURIComponent(place.stop)}`);
  return parts.length ? `#${parts.join('&')}` : '';
}
