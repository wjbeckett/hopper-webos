import type { SiloItem } from "../types";
import { episodeLabel } from "./episodeLabel";
import type { PickerTitle } from "./remotePicker";

/** The Devices picker's heading (#526), as Android TV's: a series with the episode's code and name under it. */
export function pickerTitle(item: SiloItem): PickerTitle {
  if (item.Type !== "Episode" || !item.SeriesName) return { heading: item.Name };
  const { ParentIndexNumber: season, IndexNumber: episode } = item;
  const code = season != null && episode != null ? episodeLabel(item.EpisodeLabels, item.AirDate, `S${season} E${episode}`) : "";
  return { heading: item.SeriesName, line: [code, item.Name].filter(Boolean).join(" · ") };
}
