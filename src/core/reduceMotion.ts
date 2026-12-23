/**
 * Reduce Motion (#458): a switch kept on this TV, not on the server. The page carries it as
 * `html[data-reduce-motion="true"]`, which styles.css uses to end transitions and animations at
 * once; code that animates by script asks `motionReduced`. The startup splash is not covered.
 */
const STORAGE_KEY = "hopper-reduce-motion-v1";

export function reduceMotionStored(): boolean {
  try { return localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
}

/** Puts the choice on the page; without one, the stored choice. */
export function applyReduceMotion(on = reduceMotionStored()) {
  document.documentElement.dataset.reduceMotion = on ? "true" : "false";
}

export function setReduceMotion(on: boolean) {
  try {
    if (on) localStorage.setItem(STORAGE_KEY, "1");
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* Storage blocked: the choice lasts until Hopper closes. */ }
  applyReduceMotion(on);
}

export function motionReduced(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true";
}

/** For `scrollTo`, `scrollBy` and `scrollIntoView`: a `behavior` given in script overrides the stylesheet's. */
export function scrollBehavior(): ScrollBehavior {
  return motionReduced() ? "auto" : "smooth";
}
