import { clientIdentity, getDeviceId } from "../platform/device";
import type { Session } from "../types";
import { playbackInstallationId, stopsSettled, trackStop } from "./playback";
import { requestV2, serverImageUrl } from "./silo";

export type TvLiveRefusal = { type: string; code?: string; retry_after_seconds?: number };

export type TvLiveSession = {
  id: string;
  channel_id: string;
  state: "starting" | "ready" | "reconnecting" | "ended";
  /** A bearer address. Keep it out of diagnostics. */
  master_url?: string;
  timeshift_window_seconds: number;
  heartbeat_interval_seconds: number;
  end_reason?: string;
  refusal?: TvLiveRefusal;
  inventory?: { captions: string[] };
};

export const LIVE_WINDOW_SECONDS = 300;
const pathFor = (id: string) => `/tv/sessions/${encodeURIComponent(id)}`;

/** A timeout leaves the start outcome unknown. Retrying it requires the same attempt ID. */
async function withTimeout<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new DOMException("Live TV request timed out", "AbortError"));
    }, 8_000);
  });
  try { return await Promise.race([request(controller.signal), timeout]); }
  finally { clearTimeout(timer); }
}

export function tvLiveApi(session: Session) {
  return {
    start(channelId: string, playerId: string, attemptId: string, replaceId?: string): Promise<TvLiveSession> {
      return withTimeout(async signal => {
        await stopsSettled();
        const installationId = await playbackInstallationId(session, signal);
        return requestV2(session, `/tv/channels/${encodeURIComponent(channelId)}/session`, {
          method: "POST", signal,
          headers: {
            "X-Silo-Client": clientIdentity.client,
            "X-Silo-Client-Version": clientIdentity.version,
            "X-Silo-Device-Id": getDeviceId(),
            "X-Silo-Device-Platform": "webos"
          },
          body: JSON.stringify({
            installation_id: installationId, player_instance_id: playerId, attempt_id: attemptId,
            replace_session_id: replaceId, max_timeshift_window_seconds: LIVE_WINDOW_SECONDS,
            client_capabilities: {}
          })
        });
      });
    },
    read: (id: string) => withTimeout(signal => requestV2<TvLiveSession>(session, pathFor(id), { signal, cache: "no-store" })),
    heartbeat: (id: string, paused: boolean) => withTimeout(signal => requestV2<TvLiveSession>(session, `${pathFor(id)}/heartbeat`, {
      method: "POST", signal, body: JSON.stringify({ is_paused: paused })
    })),
    stop: (id: string) => trackStop(withTimeout(signal => requestV2<void>(session, pathFor(id), { method: "DELETE", signal, keepalive: true })))
  };
}

export function tvLiveMasterUrl(session: Session, live: TvLiveSession): string {
  // The native API returns a grant on this Silo server. Media requests carry no account headers.
  return serverImageUrl(session, live.master_url);
}
