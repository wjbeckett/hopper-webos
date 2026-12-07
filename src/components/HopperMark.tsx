/**
 * Hopper brand mark (same artwork as brand/hopper-icon.svg, without the background):
 * three poster tiles, blue, pink and orange, drop into a white hopper that carries a play
 * button. The startup splash in index.html draws the same shapes as separate layers; keep
 * the two in step.
 */
export function HopperMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="180 110 664 840" aria-hidden="true" focusable="false">
      <rect x="300" y="196" width="150" height="214" rx="22" fill="#2F54FF" transform="rotate(-16 375 303)" />
      <rect x="575" y="176" width="150" height="214" rx="22" fill="#FB7F14" transform="rotate(14 650 283)" />
      <rect x="437" y="128" width="150" height="214" rx="22" fill="#F5245E" transform="rotate(-3 512 235)" />
      <path d="M232 404H792a34 34 0 0 1 29 51L612 790v64a30 30 0 0 1-30 30H442a30 30 0 0 1-30-30v-64L203 455a34 34 0 0 1 29-51Z" fill="#F2F3F5" />
      {/* Painted in the page background, so it reads as a hole in the body. */}
      <path d="M470 500c0-16 17-26 31-18l122 72c14 8 14 28 0 36l-122 72c-14 8-31-2-31-18Z" fill="var(--background, #0B0C10)" />
    </svg>
  );
}

/** Mark + "Hopper" word, for the top navigation. */
export function HopperLockup() {
  return (
    <span className="hopper-lockup">
      <HopperMark className="hopper-lockup-mark" />
      <span className="hopper-lockup-word">Hopper</span>
    </span>
  );
}
