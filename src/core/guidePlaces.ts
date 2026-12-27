/**
 * Where each profile was in the Live TV guide (#583), kept while the app runs, and the zone its
 * times are shown in.
 */
import { useEffect, useState } from "react";
import { getEffectiveSettings } from "../api/settings";
import type { Session } from "../types";
import { NOW_PLACE, type GuidePlace } from "./tvGuide";

export type GuideSpot = { row: number; top: number; place: GuidePlace; onChannel: boolean };

const places = new Map<string, GuideSpot>();
const profileKey = (session: Session) => `${session.serverUrl}|${session.userId}|${session.profileId}`;

export const guideSpot = (session: Session): GuideSpot => places.get(profileKey(session)) ?? { row: 0, top: 0, place: NOW_PLACE, onChannel: false };

export function rememberGuideSpot(session: Session, spot: GuideSpot) {
  places.set(profileKey(session), spot);
}

/** The channel changed in the player: the guide comes back on its row, at what is on now. */
export function rememberWatchedRow(session: Session, row: number) {
  rememberGuideSpot(session, { ...guideSpot(session), row, place: NOW_PLACE, onChannel: false });
}

/** The profile's `tv.timezone` once one is chosen; until then the TV's own (the server answers UTC for none). */
export function useGuideZone(session: Session): string | undefined {
  const [zone, setZone] = useState<string | undefined>();
  useEffect(() => {
    let alive = true;
    getEffectiveSettings(session, ["tv.timezone"]).then(values => {
      const entry = values.get("tv.timezone");
      if (alive) setZone(entry?.source?.startsWith("profile") && typeof entry.value === "string" ? entry.value : undefined);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [session]);
  return zone;
}
