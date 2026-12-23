import type { PlaybackPlan } from "../../api/playback";
import { audioHandling, convertedFrom, deliveredLine, deliveredParts, deliveryReasons } from "../../core/deliveredFormat";

/** "4K · Dolby Vision · Dolby 5.1" at the end of the title's line in the player's controls (#447). */
export function DeliveredLine({ plan }: { plan: PlaybackPlan | undefined }) {
  const line = deliveredLine(plan);
  return line ? <span className="player-delivered">{line}</span> : null;
}

/** Info: the picture and sound reaching the TV, and what the file had where Silo changed it. */
export function DeliveredRows({ plan, audioName }: { plan: PlaybackPlan | undefined; audioName: string }) {
  const { video, audio } = deliveredParts(plan);
  const sound = [audioName, audio].filter(Boolean).join(" · ");
  const from = convertedFrom(plan);
  return <>
    {video ? <div className="player-hud-readonly"><span>Video</span><strong>{video}</strong></div> : null}
    {sound ? <div className="player-hud-readonly"><span>Audio</span><strong>{sound}</strong></div> : null}
    {from ? <p className="player-delivered-from">From: {from}</p> : null}
  </>;
}

/** Stats: why the title plays this way, in sentences. */
export function DeliveryReasons({ plan }: { plan: PlaybackPlan | undefined }) {
  const reasons = deliveryReasons(plan);
  return reasons.length ? <div className="player-delivery-why">{reasons.map(reason => <p key={reason}>{reason}</p>)}</div> : null;
}

/** Stats: whether the sound reaches the TV as it is in the file. */
export function AudioHandlingRow({ plan }: { plan: PlaybackPlan | undefined }) {
  const handling = audioHandling(plan);
  return handling ? <div className="player-hud-readonly"><span>Sound</span><strong>{handling}</strong></div> : null;
}
