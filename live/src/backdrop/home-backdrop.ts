// The calendar page's live map backdrop, started only once the page has
// loaded and gone idle and the band is on screen, so picking a line never
// waits on it. The drawing code and the map's track (about half a megabyte)
// load then, not before.

const IDLE_TIMEOUT_MS = 2000;

function whenIdle(run: () => void): void {
  const later = (): void => {
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(run, 200);
  };
  if (document.readyState === 'complete') later();
  else addEventListener('load', later, { once: true });
}

async function start(band: HTMLElement, canvas: HTMLCanvasElement): Promise<void> {
  const { BackdropMap, loadBackdropMap } = await import('./backdrop-map');
  const map = await loadBackdropMap();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const backdrop = new BackdropMap(
    canvas,
    map,
    () => reducedMotion.matches,
    () => {
      band.classList.add('is-shown');
    },
  );
  // Drawing runs only while the band is on screen and the tab is in front.
  let onScreen = false;
  const update = (): void => {
    if (onScreen && !document.hidden) backdrop.start();
    else backdrop.stop();
  };
  new IntersectionObserver((entries) => {
    onScreen = entries.some((entry) => entry.isIntersecting);
    update();
  }).observe(band);
  document.addEventListener('visibilitychange', update);
  new ResizeObserver(() => {
    backdrop.resize();
  }).observe(canvas);
  const retheme = (): void => {
    backdrop.retheme();
  };
  new MutationObserver(retheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
  // A running loop picks up the new setting from a fresh start.
  reducedMotion.addEventListener('change', () => {
    backdrop.stop();
    update();
  });
}

const band = document.getElementById('live-backdrop');
const canvas = band?.querySelector('canvas');
if (band && canvas) {
  whenIdle(() => {
    // Nothing loads for a band scrolled out of sight.
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      start(band, canvas).catch((error: unknown) => {
        // Without the backdrop the page is the same plain page as before.
        console.warn('live backdrop', error);
      });
    });
    seen.observe(band);
  });
}
