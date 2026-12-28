const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];

/** The remote's Back, or a key that stands in for it in a browser. */
export function isBackKey(event: KeyboardEvent) {
  return BACK_KEYS.includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;
}

/**
 * Called by the Back press that closes a popup (#703). Held, Back goes on repeating after the
 * popup and its key listener have gone, and App's Back would then leave the page behind it. This
 * takes those repeats until Back is let go, or, should that key-up never arrive, until any key is
 * pressed anew, so a later press of Back keeps its own repeats.
 */
export function takeBackRepeats() {
  const onKey = (event: KeyboardEvent) => {
    if (event.type === "keyup" ? isBackKey(event) : !event.repeat) {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      return;
    }
    if (event.type === "keydown" && isBackKey(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
}
