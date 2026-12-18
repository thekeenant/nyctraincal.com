// The open stop's panel: its name and the trains due there, by line and the
// way they go, counting down live. Picked lines come first.

import { arrivalsAt, minutesText, type ArrivalGroup } from './arrivals';
import type { SubwayMap } from './geometry';
import type { LiveTrain } from './trains-api';

export class StopPanel {
  /** The open stop's id, if one is open. */
  stop: string | null = null;
  private shownKey = '';

  /** `closed` runs when someone closes the panel. */
  constructor(
    private readonly panel: HTMLElement,
    private readonly name: HTMLElement,
    private readonly list: HTMLElement,
    close: HTMLButtonElement,
    closed: () => void,
  ) {
    close.addEventListener('click', () => {
      this.close();
      closed();
    });
  }

  open(id: string): void {
    this.stop = id;
    this.shownKey = '';
    this.panel.hidden = false;
  }

  close(): void {
    this.stop = null;
    this.panel.hidden = true;
  }

  /**
   * Redraws the times if anything shown has changed; cheap enough to call
   * every second. `first` says which lines to put on top.
   */
  update(
    map: SubwayMap,
    trains: LiveTrain[],
    now: number,
    first: (route: string) => boolean,
  ): void {
    if (!this.stop) return;
    const stationName = map.stations.get(this.stop)?.name ?? 'Stop';
    const groups = arrivalsAt(map, trains, this.stop, now).sort(
      (a, b) => Number(first(b.route)) - Number(first(a.route)),
    );
    const key =
      stationName +
      JSON.stringify(groups.map((g) => [g.route, g.to, g.inSeconds.map(minutesText)]));
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.name.textContent = stationName;
    if (!groups.length) {
      const empty = document.createElement('li');
      empty.className = 'live-arrival-empty';
      empty.textContent = trains.length ? 'No trains due in the next hour' : 'Loading trains';
      this.list.replaceChildren(empty);
      return;
    }
    this.list.replaceChildren(...groups.map(row));
  }
}

function row(group: ArrivalGroup): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'live-arrival';
  const bullet = document.createElement('span');
  bullet.className = 'bullet';
  bullet.dataset.line = group.route;
  bullet.textContent = group.route;
  bullet.setAttribute('aria-label', `${group.route} train`);
  const to = document.createElement('span');
  to.className = 'live-arrival-to';
  to.textContent = `to ${group.to}`;
  const times = document.createElement('span');
  times.className = 'live-arrival-times';
  const [next, ...later] = group.inSeconds.map(minutesText);
  const strong = document.createElement('strong');
  strong.textContent = next ?? '';
  times.append(strong);
  if (later.length) times.append(`, ${later.join(', ')}`);
  li.append(bullet, to, times);
  return li;
}
