export type DolbyVisionProfileLevel = { profile: number; max_level: number; bl_compatibility_ids: number[] };

/**
 * Base-layer compatibility IDs Hopper accepts for a profile, as Silo's planner compares them with the
 * scanned file (`dv_bl_compat_id`). Profile 8: 1 is an HDR10 (PQ) base, 2 SDR, 4 HLG and 6 the Ultra HD
 * Blu-ray HDR10 (PQ) base that some profile 8 files carry (Silo's protocol notes call 1 and 6 both PQ).
 * The probe below tests codec strings by profile and level only, so it says nothing about the ID. A file
 * tagged 8.6 was sent to an SDR encode while 6 was missing from this list (#761). Android TV sends no list,
 * which Silo reads as every ID.
 */
const PROBES: { profile: number; level: number; blCompatibilityIds: number[]; types: string[] }[] = [
  { profile: 5, level: 6, blCompatibilityIds: [0], types: ['video/mp4; codecs="dvh1.05.06"', 'video/mp4; codecs="dvhe.05.06"'] },
  { profile: 8, level: 6, blCompatibilityIds: [1, 2, 4, 6], types: ['video/mp4; codecs="dvh1.08.06"', 'video/mp4; codecs="dvhe.08.06"'] }
];

let cached: DolbyVisionProfileLevel[] | null = null;

function engineAccepts(type: string): boolean {
  try {
    if (typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function" && MediaSource.isTypeSupported(type)) return true;
  } catch { /* fall through */ }
  try {
    const probe = document.createElement("video");
    return probe.canPlayType(type) !== "";
  } catch {
    return false;
  }
}

/** Profiles the TV's media engine confirms. Profile 7 is never advertised: LG webOS plays only the HDR10 base layer of dual-layer sources. */
export function detectedDolbyVisionProfiles(): DolbyVisionProfileLevel[] {
  if (!cached) cached = PROBES.filter(entry => entry.types.some(engineAccepts)).map(entry => ({ profile: entry.profile, max_level: entry.level, bl_compatibility_ids: entry.blCompatibilityIds }));
  return cached;
}

/** Mirrors Android's DolbyVisionPolicy.advertisableProfiles: with Dolby Vision off only profile 5 (which has no fallback layer) remains. */
export function advertisableDolbyVisionProfiles(enabled: boolean): DolbyVisionProfileLevel[] {
  return detectedDolbyVisionProfiles().filter(entry => enabled || entry.profile === 5);
}
