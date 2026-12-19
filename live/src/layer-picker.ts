// The map layer button in the corner, like Google Maps': it opens a small
// chooser of what goes under the lines (our paper, real streets or aerial
// photos), keeps the choice between visits and shows the credit the real
// maps need.

import { BaseMap, CREDITS, type RealMap } from './base-map';
import { lanesOpen, setLanesOpen } from './draw';
import type { View } from './view';

export type Layer = 'paper' | RealMap;

const KEY = 'live-map-layer';
const LAYERS: readonly Layer[] = ['paper', 'streets', 'satellite'];

export interface Ground {
  /** Whether our paper, shoreline and parks are drawn: no real map is on. */
  readonly paper: boolean;
  /** Points the real map, if one is on, at our view. Called every frame. */
  follow(view: View, dark: boolean): void;
}

function isLayer(value: string | null): value is Layer {
  return LAYERS.some((layer) => layer === value);
}

function saved(): Layer {
  try {
    const value = localStorage.getItem(KEY);
    return isLayer(value) ? value : 'paper';
  } catch {
    // Storage can be refused in private browsing; the paper is the default.
    return 'paper';
  }
}

function save(layer: Layer): void {
  try {
    localStorage.setItem(KEY, layer);
  } catch {
    // Without storage the choice lasts for this visit only.
  }
}

function element<T extends HTMLElement>(id: string, type: new () => T): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`#${id} is missing`);
  return found;
}

/**
 * Wires the layer button and chooser. `changed` is told when the ground
 * changes, to redraw, and whether the lanes opened or closed with it (see
 * setLanesOpen); `status` shows a line, as a problem, when a map cannot load.
 */
export function setUpLayerPicker(
  reducedMotion: MediaQueryList,
  changed: (lanesMoved: boolean) => void,
  status: (text: string, problem: true) => void,
): Ground {
  const open = element('layers-open', HTMLButtonElement);
  const menu = element('layers-menu', HTMLElement);
  const credit = element('map-credit', HTMLElement);
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[data-layer]')];
  const dark = (): boolean => document.documentElement.classList.contains('is-dark');
  let layer: Layer = 'paper';

  const ready = (): void => {
    changed(false);
  };
  const base = new BaseMap(element('base-map', HTMLElement), reducedMotion, ready, () => {
    status('Could not load the map. Showing paper.', true);
    pick('paper', false);
  });

  function showMenu(shown: boolean): void {
    menu.hidden = !shown;
    open.setAttribute('aria-expanded', String(shown));
  }

  // `keep` saves the choice; the first pick, before the page has drawn,
  // tells no one.
  function pick(next: Layer, keep: boolean, tell = true): void {
    layer = next;
    if (keep) save(next);
    // Lines close up onto their streets over a real map.
    const lanesMoved = lanesOpen() !== (next === 'paper');
    setLanesOpen(next === 'paper');
    for (const option of options) {
      option.setAttribute('aria-pressed', String(option.dataset.layer === next));
    }
    if (next === 'paper') base.hide();
    else base.show(next, dark());
    credit.replaceChildren();
    if (next !== 'paper') {
      for (const [text, href] of CREDITS[next]) {
        const link = document.createElement('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = text;
        credit.append(link, ' ');
      }
    }
    credit.hidden = next === 'paper';
    if (tell) changed(lanesMoved);
  }

  open.addEventListener('click', () => {
    showMenu(menu.hasAttribute('hidden'));
  });
  for (const option of options) {
    option.addEventListener('click', () => {
      const next = option.dataset.layer ?? null;
      if (isLayer(next)) pick(next, true);
      showMenu(false);
      open.focus();
    });
  }
  // A tap anywhere else or Escape closes the chooser.
  document.addEventListener('pointerdown', (event) => {
    if (
      !menu.hidden &&
      event.target instanceof Node &&
      !menu.parentElement?.contains(event.target)
    ) {
      showMenu(false);
    }
  });
  menu.parentElement?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      showMenu(false);
      open.focus();
    }
  });

  pick(saved(), false, false);
  return {
    get paper() {
      return layer === 'paper';
    },
    follow: (view, isDark) => {
      base.follow(view, isDark);
    },
  };
}
