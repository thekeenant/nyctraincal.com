// Where on screen a followed person is kept: the middle of the part of the
// map that no card covers. A card across the top or bottom of a phone cuts
// the map shorter; a card at the side cuts it narrower only if it would
// cover the middle.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The middle of `area` left open by `cards`, all in the same pixels. */
export function clearMiddle(area: Box, cards: Box[]): [number, number] {
  const open = { ...area };
  const shown = cards.filter(
    (c) =>
      c.right > c.left &&
      c.bottom > c.top &&
      c.right > area.left &&
      c.left < area.right &&
      c.bottom > area.top &&
      c.top < area.bottom,
  );
  const middleY = (area.top + area.bottom) / 2;
  const across = (c: Box): boolean => c.right - c.left > (area.right - area.left) / 2;
  for (const card of shown.filter(across)) {
    if ((card.top + card.bottom) / 2 < middleY) open.top = Math.max(open.top, card.bottom);
    else open.bottom = Math.min(open.bottom, card.top);
  }
  for (const card of shown.filter((c) => !across(c))) {
    const x = (open.left + open.right) / 2;
    const y = (open.top + open.bottom) / 2;
    if (card.left > x || card.right < x || card.top > y || card.bottom < y) continue;
    if ((card.left + card.right) / 2 > x) open.right = Math.min(open.right, card.left);
    else open.left = Math.max(open.left, card.right);
  }
  if (open.right - open.left < 1 || open.bottom - open.top < 1) {
    return [(area.left + area.right) / 2, middleY];
  }
  return [(open.left + open.right) / 2, (open.top + open.bottom) / 2];
}

/**
 * The open middle of the map on screen, in the canvas's own pixels, around
 * the page's cards as they are laid out now.
 */
export function uncoveredMiddle(canvas: HTMLElement): [number, number] {
  const base = canvas.getBoundingClientRect();
  const cards = [...document.querySelectorAll<HTMLElement>('.live-card, .live-stop')]
    .filter((card) => !card.hidden)
    .map((card) => {
      const r = card.getBoundingClientRect();
      return {
        left: r.left - base.left,
        top: r.top - base.top,
        right: r.right - base.left,
        bottom: r.bottom - base.top,
      };
    });
  return clearMiddle({ left: 0, top: 0, right: base.width, bottom: base.height }, cards);
}
