/**
 * Which view the Live TV tab opens (#660): On Now until the viewer picks the other, then the view
 * last picked, as Android TV's GuideView and DeviceGuideViewPreference. It is this TV's habit, not
 * a profile's, so it is kept on the TV for whoever uses it.
 */
import { useEffect, useState } from "react";

export type LiveTvView = "on_now" | "full_guide";

const KEY = "hopper-live-tv-view-v1";
const CHANGED = "hopper:live-tv-view";

export function liveTvView(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): LiveTvView {
  try {
    return storage?.getItem(KEY) === "full_guide" ? "full_guide" : "on_now";
  } catch {
    return "on_now";
  }
}

export function chooseLiveTvView(view: LiveTvView, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try { storage?.setItem(KEY, view); } catch { /* kept for this run only */ }
  chosen = view;
  window.dispatchEvent(new Event(CHANGED));
}

/** What was chosen in this run, should the TV's storage refuse to keep it. */
let chosen: LiveTvView | null = null;

export function useLiveTvView(): LiveTvView {
  const [view, setView] = useState<LiveTvView>(() => chosen ?? liveTvView());
  useEffect(() => {
    const changed = () => setView(chosen ?? liveTvView());
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, []);
  return view;
}
