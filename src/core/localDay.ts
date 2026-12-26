/**
 * The viewer's local day, kept current while a screen is open (#578): "Tomorrow", "In 8 days" and
 * what counts as upcoming all turn at midnight. One timer to the next midnight, and a look when the
 * app comes back to the front, since a TV's timers don't run while it is away.
 */
import { useEffect, useState } from "react";
import { localToday } from "./episodeGaps";

/** From `now` to just after the next local midnight. */
export function msUntilNextDay(now: Date) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 1000;
}

export function useLocalDay() {
  const [today, setToday] = useState(() => localToday());
  useEffect(() => {
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      setToday(localToday());
      timer = window.setTimeout(check, msUntilNextDay(new Date()));
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
  }, []);
  return today;
}
