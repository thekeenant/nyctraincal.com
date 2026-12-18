// The light and dark switch in the header, the same as the calendar page's:
// it saves the choice under the same key, so it carries between the pages.

const darkQuery = matchMedia('(prefers-color-scheme: dark)');

/** Wires the header's theme button, if the page has one. */
export function setUpThemeToggle(): void {
  const button = document.getElementById('theme-toggle');
  if (!button) return;
  const root = document.documentElement;
  const current = (): string => root.dataset.theme ?? (darkQuery.matches ? 'dark' : 'light');
  const sync = (): void => {
    const dark = current() === 'dark';
    root.classList.toggle('is-dark', dark);
    button.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    // The browser's bar follows a picked theme rather than the system's.
    if (root.dataset.theme) {
      const color = dark ? '#0d0d0d' : '#f6f6f3';
      document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
        meta.setAttribute('content', color);
      });
    }
  };
  button.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try {
      localStorage.setItem('theme', next);
    } catch {
      // Private browsing can refuse storage; the switch still works for this visit.
    }
    sync();
  });
  darkQuery.addEventListener('change', sync);
  sync();
}
