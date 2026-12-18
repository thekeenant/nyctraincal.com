// What a label says about a train or a station, and the list of stops to
// search, all worked out from the map so the page only places them.

import { byRoute } from './arrivals';
import { lineOf } from './draw';
import type { Shape, SubwayMap } from './geometry';
import type { StopEntry } from './stop-match';
import type { LiveTrain } from './trains-api';

/** A label's two lines. */
export interface PickText {
  title: string;
  detail: string;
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

/** Every stop with trains, for the search: name and lines, by name. */
export function stopEntries(map: SubwayMap): StopEntry[] {
  const entries: StopEntry[] = [];
  for (const [id, station] of map.stations) {
    const routes = routesAt(map, id);
    if (routes.length) entries.push({ id, name: station.name, routes });
  }
  return entries.sort(
    (a, b) => a.name.localeCompare(b.name) || byRoute(a.routes[0] ?? '', b.routes[0] ?? ''),
  );
}
