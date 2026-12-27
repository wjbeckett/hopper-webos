// Port of shared ProfileAccessLimits: a profile's rating ceiling, advisory age,
// playback quality and library allowlist. Child only fills kid-safe defaults for
// limits not yet touched in this form; turning Child off clears them. The limits
// left behind are kept, so switching Child back restores them: an accidental on
// and off must not loosen a profile.

/**
 * The rating limits offered, as on the other Silo clients: the US tiers with the national age steps
 * between them. A label names everything its tier admits, because the server lets a US limit
 * through as a whole tier: R also admits TV-MA and NC-17, so NC-17 isn't offered beside it.
 */
const CONTENT_RATING_OPTIONS: { value: string | null; label: string }[] = [
  { value: null, label: "Any" },
  { value: "G", label: "G / TV-G" },
  { value: "6", label: "6 / FSK 6" },
  { value: "PG", label: "PG / TV-PG / TV-Y7" },
  { value: "12", label: "12 / 12A / FSK 12" },
  { value: "PG-13", label: "PG-13 / TV-14" },
  { value: "15", label: "15 / MA 15+" },
  { value: "16", label: "16" },
  { value: "R", label: "R / TV-MA / NC-17" }
];

/** The options, with a stored limit that isn't one of them listed too, so it shows. */
export function contentRatingOptions(current: string | null) {
  return current === null || CONTENT_RATING_OPTIONS.some(option => option.value === current)
    ? CONTENT_RATING_OPTIONS
    : [...CONTENT_RATING_OPTIONS, { value: current, label: current }];
}

export function contentRatingLabel(rating: string | null): string {
  return contentRatingOptions(rating).find(option => option.value === rating)!.label;
}

export const DEFAULT_CHILD_CONTENT_RATING = "PG";
export const CHOOSE_A_LIBRARY_MESSAGE = "Select at least one library for this profile.";

export type AccessLimits = {
  isChild: boolean;
  maxContentRating: string | null;
  /** Titles an advisory service recommends for older viewers are hidden, 1 to 21; null is no limit. */
  maxAdvisoryAge: number | null;
  /** Also hide titles with no advisory age. No effect without `maxAdvisoryAge`. */
  requireAdvisoryAge: boolean;
  /** "1080p" or "2160p", or whatever another client stored; null is no limit. */
  maxPlaybackQuality: string | null;
  libraryRestrictionsEnabled: boolean;
  allowedLibraryIds: number[];
  /** The profile may make and follow requests (#172, `requests_allowed`). */
  requestsAllowed: boolean;
  /** Form-only flags: a choice made here, which Child then leaves alone. */
  ratingTouched: boolean;
  librariesTouched: boolean;
  requestsTouched: boolean;
  /** The limits of the mode Child was switched out of. */
  otherMode?: AccessLimits;
};

export const EMPTY_ACCESS: AccessLimits = {
  isChild: false,
  maxContentRating: null,
  maxAdvisoryAge: null,
  requireAdvisoryAge: false,
  maxPlaybackQuality: null,
  libraryRestrictionsEnabled: false,
  allowedLibraryIds: [],
  requestsAllowed: true,
  ratingTouched: false,
  librariesTouched: false,
  requestsTouched: false
};

/** Which advisory-age members the server takes (`max_advisory_age_supported`, `require_advisory_age_supported`). */
export type AdvisoryAgeSupport = "none" | "limit" | "limitAndRequire";

export const ADVISORY_AGES: number[] = Array.from({ length: 21 }, (_, index) => index + 1);

const QUALITY_OPTIONS: { value: string | null; label: string }[] = [
  { value: null, label: "No limit" },
  { value: "1080p", label: "1080p" },
  { value: "2160p", label: "4K" }
];

/** The quality limits offered; a stored value that isn't one of them is listed too, so it shows. */
export function playbackQualityOptions(current: string | null) {
  return current === null || QUALITY_OPTIONS.some(option => option.value === current)
    ? QUALITY_OPTIONS
    : [...QUALITY_OPTIONS, { value: current, label: current }];
}

export function withChild(access: AccessLimits, child: boolean): AccessLimits {
  if (child === access.isChild) return access;
  const left: AccessLimits = { ...access, otherMode: undefined };
  return { ...(access.otherMode ?? presetFor(access, child)), otherMode: left };
}

/** Child's kid-safe defaults over these limits, or no limits when it goes off. */
function presetFor(access: AccessLimits, child: boolean): AccessLimits {
  if (!child) return EMPTY_ACCESS;
  const fillRating = !access.ratingTouched && access.maxContentRating === null;
  const fillLibraries = !access.librariesTouched && !access.libraryRestrictionsEnabled;
  return {
    ...access,
    isChild: true,
    maxContentRating: fillRating ? DEFAULT_CHILD_CONTENT_RATING : access.maxContentRating,
    libraryRestrictionsEnabled: access.libraryRestrictionsEnabled || fillLibraries,
    allowedLibraryIds: fillLibraries ? [] : access.allowedLibraryIds,
    // As on the web: a child profile starts blocked from requests unless the switch was set here.
    requestsAllowed: access.requestsTouched ? access.requestsAllowed : false
  };
}

export function withRequests(access: AccessLimits, allowed: boolean): AccessLimits {
  return { ...access, requestsAllowed: allowed, requestsTouched: true };
}

export function withLibrary(access: AccessLimits, id: number, allowed: boolean): AccessLimits {
  const ids = access.allowedLibraryIds.filter(existing => existing !== id);
  return { ...access, allowedLibraryIds: allowed ? [...ids, id] : ids, librariesTouched: true };
}

function sameIds(left: number[], right: number[]): boolean {
  if (left.length !== right.length) return false;
  const wanted = new Set(right);
  return left.every(id => wanted.has(id));
}

/**
 * The form over a profile read again: a limit the form hasn't changed takes what is stored now, so
 * the next save doesn't undo what was set elsewhere. The library switch and its list go together.
 */
export function rebaseAccess(form: AccessLimits, loaded: AccessLimits, stored: AccessLimits): AccessLimits {
  const pick = <K extends keyof AccessLimits>(key: K) => (form[key] === loaded[key] ? stored[key] : form[key]);
  const libraries = allowlistChanged(form, loaded) ? form : stored;
  return {
    ...form,
    isChild: pick("isChild"),
    maxContentRating: pick("maxContentRating"),
    maxAdvisoryAge: pick("maxAdvisoryAge"),
    requireAdvisoryAge: pick("requireAdvisoryAge"),
    maxPlaybackQuality: pick("maxPlaybackQuality"),
    requestsAllowed: pick("requestsAllowed"),
    libraryRestrictionsEnabled: libraries.libraryRestrictionsEnabled,
    allowedLibraryIds: libraries.allowedLibraryIds
  };
}

function allowlistChanged(limits: AccessLimits, loaded: AccessLimits): boolean {
  return limits.libraryRestrictionsEnabled !== loaded.libraryRestrictionsEnabled
    || (limits.libraryRestrictionsEnabled && !sameIds(limits.allowedLibraryIds, loaded.allowedLibraryIds));
}

/** Restricted with no (assignable) library chosen. On edit, an untouched allowlist is not checked. */
export function needsLibrary(limits: AccessLimits, loaded: AccessLimits | null, assignable: number[] | null): boolean {
  return limits.libraryRestrictionsEnabled
    && (loaded === null || allowlistChanged(limits, loaded))
    && !limits.allowedLibraryIds.some(id => assignable === null || assignable.includes(id));
}

/** POST body members for a new profile; create omits what it doesn't set. */
export function createAccessFields(limits: AccessLimits, requestsSupported = false, ageSupport: AdvisoryAgeSupport = "none"): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (requestsSupported && !limits.requestsAllowed) fields.requests_allowed = false;
  if (limits.isChild) fields.is_child = true;
  if (limits.maxContentRating) fields.max_content_rating = limits.maxContentRating;
  if (ageSupport !== "none" && limits.maxAdvisoryAge !== null) {
    fields.max_advisory_age = limits.maxAdvisoryAge;
    if (ageSupport === "limitAndRequire" && limits.requireAdvisoryAge) fields.require_advisory_age = true;
  }
  if (limits.maxPlaybackQuality) fields.max_playback_quality = limits.maxPlaybackQuality;
  if (limits.libraryRestrictionsEnabled) {
    fields.library_restrictions_enabled = true;
    fields.allowed_library_ids = [...limits.allowedLibraryIds].sort((a, b) => a - b).map(String);
  }
  return fields;
}

/**
 * PATCH body members for an edit. `is_child` always; rating, advisory age,
 * quality and allowlist only when changed from what was loaded (null clears), so
 * a value this form can't show stays as stored. A changed allowlist keeps only
 * assignable libraries. Removing the age limit also turns off
 * `require_advisory_age`, so it doesn't come back with the next limit.
 */
export function updateAccessFields(limits: AccessLimits, loaded: AccessLimits, assignable: number[] | null, requestsSupported = false, ageSupport: AdvisoryAgeSupport = "none"): Record<string, unknown> {
  const fields: Record<string, unknown> = { is_child: limits.isChild };
  if (requestsSupported && limits.requestsAllowed !== loaded.requestsAllowed) fields.requests_allowed = limits.requestsAllowed;
  if (limits.maxContentRating !== loaded.maxContentRating) fields.max_content_rating = limits.maxContentRating;
  const ageChanged = ageSupport !== "none" && limits.maxAdvisoryAge !== loaded.maxAdvisoryAge;
  if (ageChanged) fields.max_advisory_age = limits.maxAdvisoryAge;
  if (ageSupport === "limitAndRequire") {
    if (limits.maxAdvisoryAge === null) {
      if (ageChanged) fields.require_advisory_age = false;
    } else if (limits.requireAdvisoryAge !== loaded.requireAdvisoryAge) {
      fields.require_advisory_age = limits.requireAdvisoryAge;
    }
  }
  if (limits.maxPlaybackQuality !== loaded.maxPlaybackQuality) fields.max_playback_quality = limits.maxPlaybackQuality;
  if (limits.libraryRestrictionsEnabled !== loaded.libraryRestrictionsEnabled) {
    fields.library_restrictions_enabled = limits.libraryRestrictionsEnabled;
  }
  if (allowlistChanged(limits, loaded)) {
    fields.allowed_library_ids = limits.libraryRestrictionsEnabled
      ? limits.allowedLibraryIds.filter(id => assignable === null || assignable.includes(id)).sort((a, b) => a - b).map(String)
      : [];
  }
  return fields;
}

export function ratingCeilingCaption(ceiling: string | null): string {
  return ceiling === null ? "Can watch titles of any rating." : `Can watch titles rated ${contentRatingLabel(ceiling)} and below.`;
}

export function hasProfileNamed(names: { id: string; name: string }[], name: string, excludeId?: string): boolean {
  const wanted = name.trim().toLowerCase();
  return names.some(profile => profile.id !== excludeId && profile.name.trim().toLowerCase() === wanted);
}
