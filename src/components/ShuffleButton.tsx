import { useEffect, useState } from "react";
import { errorText } from "../api/errors";
import { getShuffleCapability } from "../api/silo";
import type { Session } from "../types";

export type OnShuffle = (kind: string, id: string | number) => Promise<void>;
export type ShuffleTarget = { kind: string; id: string | number };

/**
 * Whether the server offers this profile a shuffle of `target`, and the press that starts it.
 * `supported` is undefined while the server is being asked, false without a target.
 */
export function useShuffle(session: Session, target: ShuffleTarget | null | undefined, onShuffle: OnShuffle) {
  const kind = target?.kind;
  const [answer, setAnswer] = useState<{ kind: string; supported: boolean }>();
  // The collection or library asked about: a refusal is shown only while it is the one open.
  const key = target ? `${target.kind}:${target.id}` : "";
  const [refusal, setRefusal] = useState({ key: "", text: "" });
  useEffect(() => setRefusal({ key: "", text: "" }), [key]);

  useEffect(() => {
    if (!kind) return;
    let alive = true;
    getShuffleCapability(session)
      .then(result => { if (alive) setAnswer({ kind, supported: result.available && result.scopeKinds.includes(kind) }); })
      .catch(() => { if (alive) setAnswer({ kind, supported: false }); });
    return () => { alive = false; };
  }, [session, kind]);

  async function start() {
    if (!target) return;
    setRefusal({ key: "", text: "" });
    try {
      await onShuffle(target.kind, target.id);
    } catch (cause) {
      setRefusal({ key, text: errorText(cause, "Couldn't start shuffle playback.") });
    }
  }

  const supported = !kind ? false : answer?.kind === kind ? answer.supported : undefined;
  return { supported, error: refusal.key === key ? refusal.text : "", start };
}

/** The Shuffle button of a library, a collection and a collection row's page. `waiting` keeps its place. */
export function ShuffleButton({ onClick, waiting }: { onClick: () => void; waiting?: boolean }) {
  return (
    <button
      type="button"
      data-tv-focusable={waiting ? undefined : "true"}
      className="browse-shuffle"
      disabled={waiting}
      style={waiting ? { visibility: "hidden" } : undefined}
      onClick={onClick}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
        <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
      </svg>
      <span>Shuffle</span>
    </button>
  );
}
