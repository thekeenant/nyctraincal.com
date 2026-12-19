// The lines someone rides: picked from a sheet of line bullets, kept for
// their next visit, and shown on the map at full strength while the rest
// fade back.

import { byRoute } from './arrivals';
import { lineOf } from './draw';

const STORE_KEY = 'live-lines';

/** How strong a line or train someone did not pick is drawn, 0 to 1. */
export const FADED_ALPHA = 0.2;

export class LinePicks {
  private chosen: Set<string>;
  private routes: string[] = [];

  /** `changed` runs after every pick, so the map can redraw. */
  constructor(
    private readonly button: HTMLButtonElement,
    private readonly chips: HTMLElement,
    private readonly sheet: HTMLElement,
    private readonly grid: HTMLElement,
    private readonly clear: HTMLButtonElement,
    private readonly changed: () => void,
  ) {
    this.chosen = new Set(load());
    button.addEventListener('click', () => {
      this.open(button.getAttribute('aria-expanded') !== 'true');
    });
    clear.addEventListener('click', () => {
      this.chosen.clear();
      this.update();
    });
    sheet.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this.open(false);
        button.focus();
      }
    });
  }

  /** Whether `route` is one of the picked lines. */
  picked = (route: string): boolean => this.chosen.has(lineOf(route));

  /** Adds a line to the picks, or takes it off. */
  toggle = (line: string): void => {
    if (this.chosen.has(line)) this.chosen.delete(line);
    else this.chosen.add(line);
    this.update();
  };

  /**
   * Adds every line of a color to the picks, or takes them all off if they
   * are all picked already: lines drawn in one color share their track, so
   * a tap on it cannot tell which of them was meant.
   */
  toggleColor = (line: string, colorOf: (line: string) => string): void => {
    const color = colorOf(line);
    const same = this.routes.filter((r) => colorOf(r) === color);
    const lines = same.length ? same : [line];
    const all = lines.every((r) => this.chosen.has(r));
    for (const r of lines) {
      if (all) this.chosen.delete(r);
      else this.chosen.add(r);
    }
    this.update();
  };

  /** Whether `route` should be drawn faded: something is picked, not it. */
  faded = (route: string): boolean => this.chosen.size > 0 && !this.chosen.has(lineOf(route));

  /** The lines to offer, from every route on the map. */
  setRoutes(routes: Iterable<string>): void {
    this.routes = [...new Set([...routes].map(lineOf))].sort(byRoute);
    for (const r of [...this.chosen]) if (!this.routes.includes(r)) this.chosen.delete(r);
    this.grid.replaceChildren(
      ...this.routes.map((route) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'bullet live-line-pick';
        b.dataset.line = route;
        b.textContent = route;
        b.setAttribute('aria-label', `${route} train`);
        b.addEventListener('click', () => {
          if (this.chosen.has(route)) this.chosen.delete(route);
          else this.chosen.add(route);
          this.update();
        });
        return b;
      }),
    );
    this.update();
  }

  private open(open: boolean): void {
    this.sheet.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    if (open) this.grid.querySelector<HTMLButtonElement>('button')?.focus();
  }

  // Shows the picks in the sheet and on the card, saves them, redraws.
  private update(): void {
    for (const b of this.grid.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String(this.chosen.has(b.dataset.line ?? '')));
    }
    const picked = this.routes.filter((r) => this.chosen.has(r));
    this.chips.replaceChildren(
      ...picked.map((route) => {
        const chip = document.createElement('span');
        chip.className = 'bullet live-line-chip';
        chip.dataset.line = route;
        chip.textContent = route;
        return chip;
      }),
    );
    this.button.textContent = picked.length ? 'Change lines' : 'Pick your lines';
    this.clear.hidden = !picked.length;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(picked));
    } catch {
      // Storage can be off (private windows); picks then last the visit.
    }
    this.changed();
  }
}

function load(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((r): r is string => typeof r === 'string') : [];
  } catch {
    return [];
  }
}
