export const BESTIARY_POLL_MS = 60_000;

/** Poll only while the document is visible. Returns a cleanup function. */
export function startVisiblePolling(poll: () => void, intervalMs = BESTIARY_POLL_MS): () => void {
  let last = Date.now();
  const tick = () => {
    if (document.visibilityState !== 'visible') return;
    last = Date.now();
    poll();
  };
  const timer = window.setInterval(tick, intervalMs);
  const onVisibility = () => {
    if (document.visibilityState === 'visible' && Date.now() - last >= intervalMs) tick();
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
