const BELL = "M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6v-5a6 6 0 0 0-4.500-5.800V4.500a1.500 1.500 0 0 0-3 0v.7A6 6 0 0 0 6 11v5l-2 2v1h16v-1z";

/** The icons of upcoming and missing episodes (#304, #578): Apple's symbols, redrawn. */
const PATHS = {
  calendar: "M7 2h2v2h6V2h2v2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2zM5 9v11h14V9zm2 2h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2zm-8 4h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2z",
  exclamation: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16zm-1.250 3h2.500v7h-2.500zm0 8.500h2.500V18h-2.500z",
  plus: "M10.500 4h3v6.500H20v3h-6.500V20h-3v-6.500H4v-3h6.500z",
  check: "M9.500 16.200 4.800 11.500l-2 2 6.700 6.700L21.500 8.200l-2-2z",
  bell: BELL,
  ringing: `${BELL}M4.900 3 3.500 1.900A11 11 0 0 0 1.200 8H3a9 9 0 0 1 1.900-5zM19.100 3l1.400-1.100A11 11 0 0 1 22.800 8H21a9 9 0 0 0-1.900-5z`,
  hourglass: "M6 2h12v2h-1v3.500L13.500 12l3.500 4.500V20h1v2H6v-2h1v-3.500l3.500-4.500L7 7.500V4H6zm3 2v2.800l3 3.700 3-3.700V4z",
  fold: "M14 4h2v2.600L19.600 3 21 4.400 17.400 8H20v2h-6zM4 14h6v6H8v-2.600L4.400 21 3 19.600 6.600 16H4z"
};

export type GapIconName = keyof typeof PATHS;

export function GapIcon({ name, className }: { name: GapIconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={className}>
      <path fill="currentColor" d={PATHS[name]} />
    </svg>
  );
}
