import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Dialogue, DialogueLine } from "../../api/watchCompanion";
import { formatClock } from "../../core/clock";
import { languageDisplayName } from "../../core/languageNames";

export function JustSaid({ readerRef, dialogue, party, onClose, onReplay }: {
  readerRef: RefObject<HTMLElement | null>;
  dialogue: Dialogue;
  party: boolean;
  onClose(): void;
  onReplay(line: DialogueLine): void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { close.current?.focus(); }, []);
  const message = dialogue.state === "preparing" ? "Preparing subtitles…"
    : dialogue.state === "failed" ? "Couldn't read the subtitles."
    : dialogue.state === "no_subtitles" ? "This file has no text subtitles."
    : !dialogue.lines.length ? "Nothing was said in the last 30 seconds." : "";
  return <section ref={readerRef} className="player-dialogue" role="dialog" aria-modal="true" aria-labelledby="just-said-title" data-modal="true">
      <header>
        <div>
          <h2 id="just-said-title">Just said</h2>
          {dialogue.fallback && dialogue.language ? <small>From {languageDisplayName(dialogue.language)} subtitles</small> : null}
        </div>
        <button ref={close} className="transport-button player-dialogue-close" onClick={onClose} data-dialogue-action><span>Close</span></button>
      </header>
      {message ? <p role="status">{message}</p> : <ul>
        {dialogue.lines.map((line, index) => <li key={index}>
          {party ? <div className="player-dialogue-line"><time>{formatClock(line.start_seconds)}</time><span>{line.text}</span></div>
            : <button className="player-dialogue-line" onClick={() => onReplay(line)} data-dialogue-action aria-label={`Replay from ${formatClock(line.start_seconds)}. ${line.text}`}><time>{formatClock(line.start_seconds)}</time><span>{line.text}</span></button>}
        </li>)}
      </ul>}
    </section>;
}
