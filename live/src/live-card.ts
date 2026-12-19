// The "Live trains" card in the corner. It folds down to its title bar so
// it keeps out of the way on a phone; the choice is kept between visits,
// and with none saved it starts folded on a phone.

const KEY = 'live-card';
const PHONE = '(max-width: 599px)';

/** Whether the card starts open, from the saved choice and the screen. */
export function startsOpen(saved: string | null, phone: boolean): boolean {
  if (saved === 'open') return true;
  if (saved === 'closed') return false;
  return !phone;
}

/** Wires the card's title bar to fold and unfold it. */
export function setUpLiveCard(): void {
  const card = document.getElementById('live-card');
  const toggle = document.getElementById('card-toggle');
  if (!card || !toggle) return;
  const show = (open: boolean): void => {
    card.dataset.state = open ? 'open' : 'closed';
    toggle.setAttribute('aria-expanded', String(open));
  };
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // Private browsing can refuse storage; the screen size decides instead.
  }
  show(startsOpen(saved, matchMedia(PHONE).matches));
  toggle.addEventListener('click', () => {
    const open = card.dataset.state !== 'open';
    show(open);
    try {
      localStorage.setItem(KEY, open ? 'open' : 'closed');
    } catch {
      // Without storage the card still folds, for this visit.
    }
  });
  // The panels at the bottom of a phone stop short of the card, so it never
  // covers their buttons.
  const area = card.parentElement;
  if (!area) return;
  new ResizeObserver(() => {
    area.style.setProperty('--card-bottom', `${card.offsetTop + card.offsetHeight}px`);
  }).observe(card);
}
