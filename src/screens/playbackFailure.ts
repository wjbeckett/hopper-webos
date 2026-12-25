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
 * What to try when direct play fails. The TV reports a delivery node it can't reach just like a file
 * it can't play, so a node's stream is asked for once from Silo's main server before it is converted.
 * Not when the TV opened the file but the chosen audio track isn't in it: the server's copy is the same.
 */
export function directFailureStep({ fromNode, askedMainServer, classification }: { fromNode: boolean; askedMainServer: boolean; classification: string }): "main_server" | "hls" {
  return fromNode && !askedMainServer && classification !== "audio_track_unmapped" ? "main_server" : "hls";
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
