/**
 * The buttons the player is showing that a phone may press (`context_actions_v1`, silo-roku
 * docs/silocontrol.md section 6.4): the skip pill, and Up Next's Keep Watching and Play Next Up.
 */
export type ContextActionName = "skip_intro" | "skip_recap" | "skip_credits" | "keep_watching" | "play_next";
export type ContextAction = { id: string; name: ContextActionName; remainingSeconds?: number };

export type OnScreen = {
  /** No plan, no buttons. */
  sessionId?: string;
  /** The skip pill as drawn; `undo` is Watch Intro, which isn't offered. */
  pill?: { kind: "intro" | "recap" | "credits"; key: string; undo?: boolean };
  /** Counts the Up Next prompts, so a press meant for one that was closed finds nothing. */
  prompt?: number;
  keepWatching: boolean;
  /** Up Next's Play Next Up, on its pick, with the seconds its countdown has left. */
  playNext?: { itemId: string; remainingSeconds?: number };
};

/** An id lasts as long as its prompt, pick and session, so a late press finds nothing. */
export function contextActions({ sessionId, pill, prompt = 0, keepWatching, playNext }: OnScreen): ContextAction[] {
  if (!sessionId) return [];
  const actions: ContextAction[] = [];
  if (pill && !pill.undo) actions.push({ id: `${sessionId}:${pill.key}`, name: `skip_${pill.kind}` });
  if (keepWatching) actions.push({ id: `${sessionId}:${prompt}:keep_watching`, name: "keep_watching" });
  if (playNext) {
    const left = playNext.remainingSeconds;
    actions.push({ id: `${sessionId}:${prompt}:play_next:${playNext.itemId}`, name: "play_next", ...(left != null ? { remainingSeconds: Math.max(0, Math.ceil(left)) } : {}) });
  }
  return actions;
}
