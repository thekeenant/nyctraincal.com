// The map's keyboard and zoom buttons: the arrows pan, plus and minus zoom,
// as do the two buttons in the corner.

const KEY_STEP = 80;
const KEY_PANS: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [KEY_STEP, 0],
  ArrowRight: [-KEY_STEP, 0],
  ArrowUp: [0, KEY_STEP],
  ArrowDown: [0, -KEY_STEP],
};

function button(id: string): HTMLButtonElement {
  const found = document.getElementById(id);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`#${id} is missing`);
  return found;
}

/** Wires the keys on the map and the zoom buttons to `pan` and `zoom`. */
export function setUpMapKeys(
  canvas: HTMLCanvasElement,
  pan: (dx: number, dy: number) => void,
  zoom: (factor: number) => void,
): void {
  canvas.addEventListener('keydown', (event) => {
    const step = KEY_PANS[event.key];
    if (step) pan(...step);
    else if (event.key === '+' || event.key === '=') zoom(1.4);
    else if (event.key === '-') zoom(1 / 1.4);
    else return;
    event.preventDefault();
  });
  button('zoom-in').addEventListener('click', () => {
    zoom(1.5);
  });
  button('zoom-out').addEventListener('click', () => {
    zoom(1 / 1.5);
  });
}
