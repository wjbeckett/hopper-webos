import { useEffect, useState } from "react";
import { currentRemoteStatus, subscribeRemoteStatus } from "../core/remoteStatus";

/** The pill from core/remoteStatus, over every screen, the player included. It never takes a key. */
export function RemoteStatusHost() {
  const [text, setText] = useState(currentRemoteStatus);
  useEffect(() => {
    setText(currentRemoteStatus());
    return subscribeRemoteStatus(setText);
  }, []);
  return text ? <div className="remote-status" role="status" aria-live="polite"><span aria-hidden="true" />{text}</div> : null;
}
