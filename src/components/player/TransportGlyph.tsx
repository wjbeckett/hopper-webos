/** A skip arrow: an open circle with its arrowhead at the top, turning clockwise for forward. */
export function SkipArc({ forward, strokeWidth }: { forward: boolean; strokeWidth: number }) {
  return <g fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
    <path d={forward ? "M12 4a8 8 0 1 0 7.4 4.9" : "M12 4a8 8 0 1 1-7.4 4.9"} />
    <path d={forward ? "M10.4 1.2 13.2 4 10.4 6.8" : "M13.6 1.2 10.8 4 13.6 6.8"} />
  </g>;
}

/** The player's transport glyphs: dark-disc buttons inverting to Paper on focus. */
export function TransportGlyph({ name, seconds = 0 }: { name: "play" | "pause" | "back10" | "forward30" | "subtitles" | "dialogue" | "audio" | "tune" | "close" | "upNext" | "channels"; seconds?: number }) {
  const arc = (forward: boolean, seconds: number) => <g>
    <SkipArc forward={forward} strokeWidth={2.1} />
    <text x="12" y="15.6" textAnchor="middle" fontSize="7.6" fontWeight="700" fill="currentColor" stroke="none" fontFamily="inherit">{seconds}</text>
  </g>;
  switch (name) {
    case "play": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.2 5.6v12.8c0 .9 1 1.4 1.7.9l9-6.4c.6-.4.6-1.4 0-1.8l-9-6.4c-.7-.5-1.7 0-1.7.9z" fill="currentColor" /></svg>;
    case "pause": return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.4" y="5" width="3.9" height="14" rx="1.3" fill="currentColor" /><rect x="13.7" y="5" width="3.9" height="14" rx="1.3" fill="currentColor" /></svg>;
    case "back10": return <svg viewBox="0 0 24 24" aria-hidden="true">{arc(false, seconds)}</svg>;
    case "audio": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 9.5h3.2L12 5.8v12.4l-4.3-3.7H4.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><path d="M15.4 9.2a4 4 0 0 1 0 5.6M17.9 6.8a7.4 7.4 0 0 1 0 10.4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>;
    case "forward30": return <svg viewBox="0 0 24 24" aria-hidden="true">{arc(true, seconds)}</svg>;
    case "subtitles": return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.4" y="4.8" width="17.2" height="14.4" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.9" /><path d="M6.6 14.6h6.2M15.2 14.6h2.4M6.6 10.4h2.2M11 10.4h6.6" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" /></svg>;
    case "dialogue": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6L7 21v-3.5H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Zm1.5 5h9m-9 4h6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>;
    case "tune": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h9m4 0h3M4 16h3m4 0h9" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" /><circle cx="15" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.9" /><circle cx="9" cy="16" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.9" /></svg>;
    case "close": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 6.6l10.8 10.8M17.4 6.6 6.6 17.4" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" /></svg>;
    case "channels": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" /></svg>;
    case "upNext": return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5v14l11-7L4 5zm13 0v14h3V5h-3z" fill="currentColor" /></svg>;
  }
}
