// What a label says about a train or a station, and the list of stops to
// search, all worked out from the map so the page only places them.

import { lineOf } from './draw';
import type { Shape, SubwayMap } from './geometry';
import type { LiveTrain } from './trains-api';

/** A label's two lines. */
export interface PickText {
  title: string;
  detail: string;
}

/** One stop in the search list: its id and how it reads there. */
export interface StopOption {
  id: string;
  label: string;
}

/** The routes that stop at a station, in the MTA's usual order. */
export function routesAt(map: SubwayMap, stationId: string): string[] {
  const routes = new Set((map.byStation.get(stationId) ?? []).map((s) => lineOf(s.route)));
  return [...routes].sort(byRoute);
}

export function stationText(map: SubwayMap, stationId: string): PickText {
  const name = map.stations.get(stationId)?.name ?? 'Station';
  const routes = routesAt(map, stationId);
  return { title: name, detail: routes.length ? `Trains: ${routes.join(' ')}` : 'No trains' };
}

/** A train's label; `shape` is the track it was placed on, if any. */
export function trainText(map: SubwayMap, train: LiveTrain, shape?: Shape): PickText {
  const last = shape?.stops[shape.stops.length - 1]?.[0];
  const end = last ? map.stations.get(last)?.name : undefined;
  const next = map.stations.get(train.nextStop)?.name;
  const title = end ? `${train.route} train to ${end}` : `${train.route} train`;
  const where = train.motion === 'stopped' ? 'At' : 'Next stop';
  return { title, detail: next ? `${where}: ${next}` : 'Running now' };
}

/**
 * Every stop once, labeled with its routes, sorted by name. Stops that read
 * the same (two "86 St" on the same routes) get their id added.
 */
export function stopOptions(map: SubwayMap): StopOption[] {
  const options: StopOption[] = [];
  for (const [id, station] of map.stations) {
    const routes = routesAt(map, id);
    if (!routes.length) continue;
    options.push({ id, label: `${station.name} (${routes.join(' ')})` });
  }
  const seen = new Map<string, number>();
  for (const o of options) seen.set(o.label, (seen.get(o.label) ?? 0) + 1);
  for (const o of options) if ((seen.get(o.label) ?? 0) > 1) o.label += ` #${o.id}`;
  return options.sort((a, b) => a.label.localeCompare(b.label));
}

// Numbers first, then letters, then the shuttles and others.
function byRoute(a: string, b: string): number {
  const rank = (r: string): number => (/^\d/.test(r) ? 0 : r.length === 1 ? 1 : 2);
  return rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true });
}
