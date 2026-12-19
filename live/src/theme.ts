// Colors for the map, read from the page's CSS tokens so light and dark
// follow the rest of the site.

export interface Look {
  marker: string;
  station: string;
  car: string;
}

export interface Theme {
  paper: string;
  grain: string;
  ink: string;
  /** The soft green the parks are shaded in. */
  park: string;
  /** The flags where a followed trip starts and ends. */
  flags: [string, string];
  /** The soft blue the water is shaded in. */
  water: string;
  dark: boolean;
  byLine: Map<string, Look>;
}

const LINES = [
  'A',
  'C',
  'E',
  'B',
  'D',
  'F',
  'M',
  'G',
  'J',
  'Z',
  'L',
  'N',
  'Q',
  'R',
  'W',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  'S',
  'SI',
];

export function readTheme(): Theme {
  const root = getComputedStyle(document.documentElement);
  const token = (name: string): string => root.getPropertyValue(name).trim();
  const paper = token('--paper');
  const ink = token('--ink');
  // Line colors are data in app.css, keyed by data-line.
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.append(probe);
  const byLine = new Map<string, Look>();
  for (const line of LINES) {
    probe.dataset.line = line;
    const color = getComputedStyle(probe).getPropertyValue('--line').trim();
    byLine.set(line, {
      marker: mix(mix(color, paper, 0.22), ink, 0.12),
      station: mix(color, ink, 0.5),
      car: mix(color, ink, 0.38),
    });
  }
  probe.remove();
  const html = document.documentElement;
  const dark =
    html.classList.contains('is-dark') ||
    html.dataset.theme === 'dark' ||
    (!html.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  return {
    paper,
    grain: token('--paper-grain'),
    ink,
    park: token('--park'),
    flags: [token('--flag-start'), token('--flag-end')],
    water: token('--water'),
    dark,
    byLine,
  };
}

/** Mixes two colors, each a hex token or an `rgb()` from an earlier mix. */
export function mix(a: string, b: string, t: number): string {
  const pa = channels(a);
  const pb = channels(b);
  return `rgb(${pa.map((v, i) => Math.round(v + ((pb[i] ?? v) - v) * t)).join(' ')})`;
}

function channels(color: string): number[] {
  const rgb = /^rgb\((\d+) (\d+) (\d+)\)$/.exec(color);
  if (rgb) return rgb.slice(1).map(Number);
  const h = color.replace('#', '');
  const full = h.length === 3 ? h.replace(/./g, '$&$&') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}
