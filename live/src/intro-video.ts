// The popup on a first visit showing the TikTok the map is drawn after.
// It shows once per browser; the video is only fetched when it shows, so
// later visits never load anything from TikTok.

const KEY = 'live-intro-seen';
const PLAYER = 'https://www.tiktok.com/player/v1/7718630858718055711?description=1&rel=0';

/** Whether the popup shows, from what the browser saved. */
export function showsIntro(saved: string | null): boolean {
  return saved === null;
}

/** Opens the popup on a first visit and remembers when it is closed. */
export function setUpIntroVideo(): void {
  const dialog = document.getElementById('live-intro');
  const frame = document.getElementById('live-intro-frame');
  const close = document.getElementById('live-intro-close');
  if (!(dialog instanceof HTMLDialogElement) || !(frame instanceof HTMLIFrameElement)) return;
  let saved: string | null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // Without storage it would show on every visit, which is worse than never.
    return;
  }
  if (!showsIntro(saved)) return;
  dialog.addEventListener('close', () => {
    // Stops the video, and keeps it closed on later visits.
    frame.removeAttribute('src');
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      // Nothing to keep it in; it was shown once.
    }
  });
  close?.addEventListener('click', () => {
    dialog.close();
  });
  // A tap on the dimmed map around it closes it too.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  frame.src = PLAYER;
  dialog.showModal();
}
