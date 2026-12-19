// The panel for a tapped person or train. A person's shows their trip,
// leg by leg, and what they are doing now; a train's says where it goes
// and adds its line to your lines or takes it off. On a phone it is a
// strip along the bottom with the title and one status line; the more
// button opens the rest.

import { partyLine } from './parties';
import { minutesText } from './arrivals';
import { lineOf } from './draw';
import type { SubwayMap } from './geometry';
import type { Life, Whereabouts } from './people';
import type { PickText } from './picks';
import type { Ridership } from './ridership';
import { trainLoad } from './crowd-size';
import { ridersPerCarLine } from './ridership-text';

export interface PersonNow {
  life: Life;
  /** Where they are; null once they have left. */
  where: Whereabouts | null;
  /**
   * Seconds until the train they wait for comes, or, riding, until it
   * reaches their stop; null if not known.
   */
  dueIn: number | null;
  /** Whether the map is keeping them in the middle. */
  following: boolean;
}

export class DetailPanel {
  /** Real average ridership, once it has loaded. */
  ridership: Ridership | null = null;
  private shownKey = '';
  private readonly more: HTMLButtonElement;

  /**
   * `closed` runs when someone closes it, `toggleLine` adds or drops a
   * line, `follow` turns the map following the person or train shown on or
   * off, and `showTrip` zooms out to a person's whole trip.
   */
  constructor(
    private readonly panel: HTMLElement,
    private readonly title: HTMLElement,
    private readonly body: HTMLElement,
    close: HTMLButtonElement,
    closed: () => void,
    private readonly toggleLine: (line: string) => void,
    private readonly follow: () => void,
    private readonly showTrip: () => void,
  ) {
    close.addEventListener('click', () => {
      this.close();
      closed();
    });
    const more = panel.querySelector('.live-detail-more');
    if (!(more instanceof HTMLButtonElement)) throw new Error('.live-detail-more is missing');
    this.more = more;
    more.addEventListener('click', () => {
      this.expand(more.getAttribute('aria-expanded') !== 'true');
    });
  }

  /** Opens or folds the rest of the card; only a phone shows it folded. */
  private expand(open: boolean): void {
    this.panel.classList.toggle('is-expanded', open);
    this.more.setAttribute('aria-expanded', String(open));
  }

  get open(): boolean {
    return !this.panel.hidden;
  }

  close(): void {
    this.panel.hidden = true;
    this.shownKey = '';
    this.expand(false);
  }

  /** Shows a person's trip; cheap to call every frame. */
  person(map: SubwayMap, now: PersonNow): void {
    const { life, where } = now;
    const trip = life.trip;
    const name = (id: string): string => map.stations.get(id)?.name ?? 'a stop';
    const status = statusOf(now, name);
    const key = `p${String(life.id)}|${status}|${String(life.leg)}|${trip?.reason ?? ''}|${String(now.following)}`;
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.panel.hidden = false;
    this.title.textContent = trip?.reason ?? 'On their way';
    this.more.setAttribute('aria-label', 'Show trip');
    // "From near Times Sq, with 2 friends", or either alone.
    const with_ = partyLine(life.member);
    const fromText = [trip ? `From ${trip.from}` : '', with_?.toLowerCase() ?? '']
      .filter(Boolean)
      .join(', ');
    const from = paragraph(
      'live-detail-from',
      fromText.charAt(0).toUpperCase() + fromText.slice(1),
    );
    const now_ = paragraph('live-detail-status', status);
    const legs = document.createElement('ol');
    legs.className = 'live-detail-legs';
    for (const [k, leg] of (trip?.legs ?? [life.ride]).entries()) {
      const li = document.createElement('li');
      if (k === life.leg && where) li.setAttribute('aria-current', 'step');
      if (k < life.leg || !where) li.classList.add('is-done');
      li.append(bullet(leg.route), `${name(leg.board)} to ${name(leg.alight)}`);
      legs.append(li);
    }
    const parts: HTMLElement[] = [from, now_, legs];
    if (where) {
      parts.push(this.followButton(now.following));
    }
    if (trip?.legs.length) parts.push(this.tripButton());
    this.body.replaceChildren(...parts);
  }

  // Zooms out to the whole trip, from its green flag to its red one.
  private tripButton(): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'live-detail-action';
    button.textContent = 'Show whole trip';
    button.addEventListener('click', () => {
      this.showTrip();
    });
    return button;
  }

  // Following on or off; dragging the map also lets them go.
  private followButton(following: boolean): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'live-detail-action';
    button.setAttribute('aria-pressed', String(following));
    button.textContent = following ? 'Following on the map' : 'Follow on the map';
    button.addEventListener('click', () => {
      this.follow();
    });
    return button;
  }

  /**
   * Shows a train, its next stops with minutes to each, and a button to
   * add its line to yours or take it off.
   */
  train(
    text: PickText,
    route: string,
    picked: boolean,
    stops: [string, number][],
    following: boolean,
    trip: { id: string; ahead: string[] },
  ): void {
    const line = lineOf(route);
    const times = stops.map(([stop, seconds]): [string, string] => [stop, minutesText(seconds)]);
    // The hour's average car, as full as this train is next to the average
    // one: some trains run packed, some nearly empty.
    const now = new Date();
    const riders = this.ridership
      ? ridersPerCarLine(
          this.ridership.ridersPerCar(now) * trainLoad(this.ridership, trip.id, trip.ahead, now),
        )
      : '';
    const key = `t${text.title}|${JSON.stringify(times)}|${String(picked)}|${String(following)}|${riders}`;
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.panel.hidden = false;
    this.title.replaceChildren(bullet(route), text.title);
    this.more.setAttribute('aria-label', 'Show next stops');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'live-detail-action';
    button.textContent = picked
      ? `Remove the ${line} from your lines`
      : `Add the ${line} to your lines`;
    button.addEventListener('click', () => {
      this.toggleLine(line);
    });
    const list = document.createElement('ol');
    list.className = 'live-detail-stops';
    list.setAttribute('aria-label', 'Next stops');
    for (const [stop, time] of times) {
      const li = document.createElement('li');
      const when = document.createElement('span');
      when.textContent = time;
      li.append(stop, when);
      list.append(li);
    }
    const parts: HTMLElement[] = [
      times.length ? list : paragraph('live-detail-status', text.detail),
    ];
    if (riders) parts.push(paragraph('live-detail-riders', riders));
    this.body.replaceChildren(...parts, this.followButton(following), button);
  }
}

function statusOf({ life, where, dueIn }: PersonNow, name: (id: string) => string): string {
  const ride = life.ride;
  if (!where) return `Arrived: ${life.trip?.to ?? name(ride.alight)}`;
  if (where.kind === 'riding') {
    const off = `Riding the ${ride.route}, getting off at ${name(ride.alight)}`;
    return dueIn === null ? off : `${off} in ${minutesText(dueIn).toLowerCase()}`;
  }
  switch (where.state) {
    case 'waiting':
    case 'arriving':
      if (dueIn === null) return `Waiting at ${name(ride.board)} for a ${ride.route}`;
      if (dueIn === 0) return `Waiting at ${name(ride.board)}: the ${ride.route} is here`;
      return dueIn < 60
        ? `Waiting at ${name(ride.board)}: the ${ride.route} is almost here`
        : `Waiting at ${name(ride.board)}: the ${ride.route} comes in ${String(Math.round(dueIn / 60))} min`;
    case 'boarding':
      return `Getting on the ${ride.route} at ${name(ride.board)}`;
    case 'exiting':
      return `Getting off at ${name(ride.alight)}`;
    case 'crossing':
      return `Crossing over the tracks to the ${ride.route}`;
    case 'stairs':
      return `Taking the stairs to the ${ride.route}`;
    case 'leaving':
      return `Arrived: ${life.trip?.to ?? name(ride.alight)}`;
  }
}

function bullet(route: string): HTMLElement {
  const b = document.createElement('span');
  b.className = 'bullet';
  b.dataset.line = lineOf(route);
  b.textContent = lineOf(route);
  b.setAttribute('aria-label', `${lineOf(route)} train`);
  return b;
}

function paragraph(className: string, text: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = className;
  p.textContent = text;
  return p;
}
