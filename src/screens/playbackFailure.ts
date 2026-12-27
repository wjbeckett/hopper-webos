import type { PlaybackFailure } from "../api/playback";

/** hls.js fatal errors that mean the TV could not decode or take the media it was given. */
const DECODER_DETAILS = new Set([
  "bufferAddCodecError",
  "bufferAppendError",
  "bufferAppendingError",
  "bufferIncompatibleCodecsError",
  "fragParsingError",
  "manifestIncompatibleCodecsError",
  "fragDecryptError"
]);

/** Failures further apart than this are counted afresh: the stream played in between. */
export const STREAM_FAILURE_WINDOW_MS = 60_000;

/**
 * Counts a stream failure into `failures` and returns the attempt it is. Failures close together
 * count up. So does every failure while a stream a recovery started hasn't played yet
 * (`unplayedRecovery`), however long apart (#633): a replan that takes Silo half a minute, followed by
 * a stream that never plays, would otherwise start over at 1 every time and never reach the error.
 */
export function countStreamFailure(failures: { count: number; at: number }, now: number, unplayedRecovery: boolean): number {
  if (!unplayedRecovery && now - failures.at > STREAM_FAILURE_WINDOW_MS) failures.count = 0;
  failures.at = now;
  failures.count += 1;
  return failures.count;
}

/**
 * What to try after a stream failed. A direct-played file goes to HLS first, once per player: Silo
 * may keep sending the file, and nothing would end that. After that, `attempt` counts failures close
 * together: a plan that avoids the failed one, then Dolby audio converted, then nothing is left.
 */
export function recoveryStep({ direct, directGivenUp, attempt, dolby }: { direct: boolean; directGivenUp: boolean; attempt: number; dolby: boolean }): "without_direct" | "replan" | "without_dolby" | "give_up" {
  if (direct && !directGivenUp) return "without_direct";
  if (attempt > (dolby ? 2 : 1)) return "give_up";
  return dolby && attempt === 2 ? "without_dolby" : "replan";
}

/**
 * Classifies a stream failure for a `failure_recovery` replan, with Android TV's classifications
 * (TvPlayerViewModel.failureClassification): the TV could not decode or open the media →
 * decoder_failure; the server answered with an error status → http_failure, or source_unavailable
 * for a missing file; anything else → player_failure. Network loss (transport_stall) never gets
 * here: Hopper's connection check handles it.
 */
export function classifyPlaybackFailure(failure: { hlsDetails?: string; httpStatus?: number; mediaErrorCode?: number }): PlaybackFailure {
  const { hlsDetails, httpStatus, mediaErrorCode } = failure;
  if (mediaErrorCode != null) {
    const message = `media error ${mediaErrorCode}`;
    return { classification: mediaErrorCode === 3 || mediaErrorCode === 4 ? "decoder_failure" : "player_failure", message };
  }
  const message = hlsDetails ? `hls ${hlsDetails}${httpStatus ? ` (HTTP ${httpStatus})` : ""}` : "playback failure";
  if (httpStatus === 404 || httpStatus === 410) return { classification: "source_unavailable", message };
  if (httpStatus && httpStatus >= 400) return { classification: "http_failure", message };
  if (hlsDetails && DECODER_DETAILS.has(hlsDetails)) return { classification: "decoder_failure", message };
  return { classification: "player_failure", message };
}
