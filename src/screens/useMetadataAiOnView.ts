import { profileScope } from "../core/profileScope";
import { useEffect, useState } from "react";
import { getMetadataAiOnView, type MetadataAiOnView } from "../api/silo";
import type { Session } from "../types";

/** The metadata-AI capability per server and profile, read once per app run. */
const metadataAiOnView = new Map<string, Promise<MetadataAiOnView>>();

export function useMetadataAiOnView(session: Session) {
  const key = profileScope(session);
  const [onView, setOnView] = useState<MetadataAiOnView>("off");
  useEffect(() => {
    let alive = true;
    let pending = metadataAiOnView.get(key);
    if (!pending) {
      // A failed lookup is not kept: the next screen asks again.
      pending = getMetadataAiOnView(session).catch(() => {
        metadataAiOnView.delete(key);
        return "off" as const;
      });
      metadataAiOnView.set(key, pending);
    }
    void pending.then(value => { if (alive) setOnView(value); });
    return () => { alive = false; };
  }, [key]);
  return onView;
}
