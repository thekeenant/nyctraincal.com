// The stop search: a combobox drawn by the page (WAI-ARIA's list
// autocomplete pattern), so it looks and works the same on every browser
// and phone. Type to see matching stops with their lines; arrow keys or a
// tap pick one.

import { searchStops, type StopEntry } from './stop-match';

export class StopSearch {
  private stops: StopEntry[] = [];
  private shown: StopEntry[] = [];
  private active = -1;

  /** `picked` runs with a stop's id when one is chosen. */
  constructor(
    private readonly input: HTMLInputElement,
    private readonly list: HTMLUListElement,
    private readonly clear: HTMLButtonElement,
    private readonly picked: (id: string) => void,
  ) {
    input.addEventListener('input', () => {
      this.clear.hidden = !input.value;
      this.fill(searchStops(this.stops, input.value));
    });
    input.addEventListener('focus', () => {
      if (input.value) this.fill(searchStops(this.stops, input.value));
    });
    input.addEventListener('keydown', (event) => {
      this.key(event);
    });
    // A tap on the list is not a blur away from it.
    list.addEventListener('pointerdown', (event) => {
      event.preventDefault();
    });
    input.addEventListener('blur', () => {
      this.close();
    });
    clear.addEventListener('click', () => {
      input.value = '';
      clear.hidden = true;
      this.close();
      input.focus();
    });
  }

  setStops(stops: StopEntry[]): void {
    this.stops = stops;
  }

  /** Puts a stop's name in the box, as if picked. */
  show(id: string): void {
    const stop = this.stops.find((s) => s.id === id);
    if (!stop) return;
    this.input.value = stop.name;
    this.clear.hidden = false;
  }

  private key(event: KeyboardEvent): void {
    const n = this.shown.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!n) {
        this.fill(searchStops(this.stops, this.input.value));
        return;
      }
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.mark((this.active + step + n) % n);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const stop = this.shown[Math.max(0, this.active)];
      if (stop) this.choose(stop);
    } else if (event.key === 'Escape') {
      if (!this.list.hidden) this.close();
      else {
        this.input.value = '';
        this.clear.hidden = true;
      }
    }
  }

  // A stop is picked: the list closes, and the box lets go so the phone's
  // keyboard goes away and the map shows.
  private choose(stop: StopEntry): void {
    this.input.value = stop.name;
    this.clear.hidden = false;
    this.close();
    this.input.blur();
    this.picked(stop.id);
  }

  private close(): void {
    this.shown = [];
    this.active = -1;
    this.list.hidden = true;
    this.list.replaceChildren();
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  // Lists `stops` under the box, or closes the list when there are none.
  private fill(stops: StopEntry[]): void {
    this.shown = stops;
    this.active = -1;
    const open =
      stops.length > 0 || (this.input.value.trim() !== '' && document.activeElement === this.input);
    this.list.hidden = !open;
    this.input.setAttribute('aria-expanded', String(open));
    this.input.removeAttribute('aria-activedescendant');
    if (!stops.length) {
      this.list.replaceChildren(...(open ? [row('live-result-empty', 'No stops match')] : []));
      return;
    }
    this.list.replaceChildren(
      ...stops.map((stop, i) => {
        const li = row('live-result', '');
        li.id = `stop-result-${String(i)}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        const name = document.createElement('span');
        name.className = 'live-result-name';
        name.textContent = stop.name;
        const lines = document.createElement('span');
        lines.className = 'live-result-lines';
        lines.setAttribute('aria-label', `Lines ${stop.routes.join(', ')}`);
        for (const route of stop.routes) {
          const b = document.createElement('span');
          b.className = 'bullet';
          b.dataset.line = route;
          b.textContent = route;
          b.setAttribute('aria-hidden', 'true');
          lines.append(b);
        }
        li.append(name, lines);
        li.addEventListener('click', () => {
          this.choose(stop);
        });
        li.addEventListener('pointermove', () => {
          this.mark(i);
        });
        return li;
      }),
    );
  }

  private mark(i: number): void {
    this.active = i;
    for (const [k, li] of [...this.list.children].entries()) {
      li.setAttribute('aria-selected', String(k === i));
    }
    const li = this.list.children[i];
    if (li) {
      this.input.setAttribute('aria-activedescendant', li.id);
      li.scrollIntoView({ block: 'nearest' });
    }
  }
}

function row(className: string, text: string): HTMLLIElement {
  const li = document.createElement('li');
  li.className = className;
  li.textContent = text;
  return li;
}
