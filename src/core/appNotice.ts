/**
 * A short message shown over whatever screen is up, then gone (#227): Android's long toast, which
 * the player uses to say why it left. `components/AppNotice.tsx` draws it; nothing focuses it.
 */
export type AppNotice = { id: number; text: string };

/** How long a notice stays up. Longer than Android's long toast (3.5 s): a TV is read from across the room. */
export const APP_NOTICE_MS = 8000;

let current: AppNotice | null = null;
let counter = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(notice: AppNotice | null) => void>();

function publish(next: AppNotice | null) {
  current = next;
  listeners.forEach(listener => listener(next));
}

export function showAppNotice(text: string) {
  if (timer) clearTimeout(timer);
  const notice = { id: ++counter, text };
  publish(notice);
  timer = setTimeout(() => { if (current === notice) publish(null); }, APP_NOTICE_MS);
}

export function currentAppNotice() { return current; }

export function subscribeAppNotice(listener: (notice: AppNotice | null) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
