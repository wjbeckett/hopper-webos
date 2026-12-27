import { useEffect, useState } from "react";
import { mayPass } from "../api/errors";
import { getTvAvailable } from "../api/tv";
import type { Session } from "../types";
import { subscribeTvChanges } from "./tvChanges";

const RETRY_MS = 30_000;

/**
 * Whether the signed-in profile has Live TV (#583): undefined until the server has said. Asked when
 * a profile opens and again after a lost connection; a server that could not answer is asked again.
 */
export function useLiveTvAvailable(session: Session | null, epoch: number): boolean | undefined {
  const key = session?.profileId ? `${session.serverUrl}|${session.userId}|${session.profileId}` : "";
  const [answer, setAnswer] = useState<{ key: string; available: boolean }>();
  useEffect(() => {
    if (!session?.profileId) return;
    let alive = true;
    let timer: number | undefined;
    const ask = () => {
      getTvAvailable(session).then(
        available => { if (alive) setAnswer({ key, available }); },
        cause => { if (alive && mayPass(cause)) timer = window.setTimeout(ask, RETRY_MS); }
      );
    };
    ask();
    // The server changed Live TV (#671): it may have been turned on or off, or the profile may
    // have gained its first channel or lost its last.
    const unsubscribe = subscribeTvChanges(() => { window.clearTimeout(timer); ask(); });
    return () => { alive = false; window.clearTimeout(timer); unsubscribe(); };
  }, [key, epoch]);
  return answer && answer.key === key ? answer.available : undefined;
}
