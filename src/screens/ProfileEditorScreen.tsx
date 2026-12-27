import { useCallback, useEffect, useRef, useState } from "react";
import {
  createProfile,
  getAvatarCatalog,
  getAssignableLibraries,
  getEditableProfileList,
  profileErrorMessage,
  updateProfile,
  type EditableProfile
} from "../api/silo";
import { getTitleAllowanceSupport, type TitleAllowanceSupport } from "../api/titleAllowances";
import { AllowedTitlesPage } from "../components/AllowedTitlesPage";
import { canHaveAllowances, saveMayHaveHappened } from "../core/allowedTitles";
import type { ManagerRun } from "../core/managerSession";
import { LoadingState } from "../components/LoadingState";
import { ProfileForm, type AllowancesEntry, type LibrariesState } from "../components/ProfileForm";
import { BUNDLED_CATEGORIES, type AvatarCategory } from "../core/profileAvatars";
import {
  CHOOSE_A_LIBRARY_MESSAGE,
  EMPTY_ACCESS,
  createAccessFields,
  hasProfileNamed,
  needsLibrary,
  updateAccessFields,
  withRequests,
  withChild,
  withLibrary,
  type AccessLimits,
  type AdvisoryAgeSupport
} from "../core/profileAccess";
import type { Session } from "../types";
import { errorText, PlainError } from "../api/errors";
import { LoadError } from "../components/LoadError";

function accessOf(profile: EditableProfile): AccessLimits {
  return {
    ...EMPTY_ACCESS,
    isChild: profile.isChild,
    maxContentRating: profile.maxContentRating,
    maxAdvisoryAge: profile.maxAdvisoryAge,
    requireAdvisoryAge: profile.requireAdvisoryAge,
    maxPlaybackQuality: profile.maxPlaybackQuality,
    libraryRestrictionsEnabled: profile.libraryRestrictionsEnabled,
    allowedLibraryIds: profile.allowedLibraryIds,
    requestsAllowed: profile.requestsAllowed
  };
}

/** `profileId` absent = Create (TvCreateProfileViewModel), present = Edit (TvEditProfileViewModel). */
export function ProfileEditorScreen({ session, run, profileId, onDone, onCancel }: {
  session: Session;
  /** Runs a call as the household manager, asking for its PIN again where the server wants it. */
  run: ManagerRun;
  profileId?: string;
  onDone: (savedChild: boolean) => void;
  onCancel: () => void;
}) {
  const editing = profileId !== undefined;
  const [loading, setLoading] = useState(editing);
  const [name, setName] = useState("");
  const [selectedAvatar, setSelectedAvatar] = useState<string | null>(null);
  const [selectedAvatarUrl, setSelectedAvatarUrl] = useState<string>();
  const [avatarCategories, setAvatarCategories] = useState<AvatarCategory[]>([]);
  const [browsedCategory, setBrowsedCategory] = useState<string | null>(null);
  /** The avatar the profile had: a save sends the avatar only when it changed, so an upload is left alone. */
  /** The stored name: the Allowed titles page saves at once, so it names that profile, not a typed rename. */
  const [loadedName, setLoadedName] = useState("");
  const [loadedAvatar, setLoadedAvatar] = useState<string | null>(null);
  const [access, setAccess] = useState<AccessLimits>(EMPTY_ACCESS);
  /** The server has the per-profile requests switch (#172, `requests_allowed_supported`). */
  const [requestsSupported, setRequestsSupported] = useState(false);
  const [libraries, setLibraries] = useState<LibrariesState>({ kind: "loading" });
  /** The server has the advisory-age limit, and its "require" switch (#597). */
  const [advisoryAgeSupport, setAdvisoryAgeSupport] = useState<AdvisoryAgeSupport>("none");
  /** The stored profile has a limit that titles can be allowed above, and what the server said about that. */
  const [allowable, setAllowable] = useState(false);
  const [allowances, setAllowances] = useState<AllowancesEntry>("hidden");
  const allowanceSupport = useRef<TitleAllowanceSupport | null>(null);
  const [allowancesOpen, setAllowancesOpen] = useState(false);
  const [leftAllowances, setLeftAllowances] = useState(false);
  /** Cleared once the form is left: a save that answers later must not close whatever is open by then. */
  const shownRef = useRef(true);
  useEffect(() => {
    shownRef.current = true;
    return () => { shownRef.current = false; };
  }, []);
  /** A save ended without a clear answer and the profile hasn't been read since: nothing is saved until it is. */
  const staleProfile = useRef(false);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the profile to edit isn't here. */
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  // Loaded state an edit compares against (Android loadedHasPin / loadedAccess).
  const existing = useRef<EditableProfile[]>([]);
  const loadedHasPin = useRef(false);
  const loadedAccess = useRef<AccessLimits>(EMPTY_ACCESS);

  const loadLibraries = useCallback(() => {
    setLibraries(current => current.kind === "failed" ? { ...current, retrying: true } : { kind: "loading" });
    getAssignableLibraries(session)
      .then(result => setLibraries({ kind: "loaded", libraries: result }))
      .catch(() => setLibraries({ kind: "failed", message: "", retrying: false }));
  }, [session]);

  const checkAllowances = useCallback(() => {
    setAllowances(current => current === "failed" ? "retrying" : current);
    run(manager => getTitleAllowanceSupport(session, manager))
      .then(support => {
        allowanceSupport.current = support;
        setAllowances(support.available ? "available" : "hidden");
      })
      .catch(() => setAllowances("failed"));
  }, [run, session]);

  useEffect(() => {
    if (allowable) checkAllowances();
  }, [allowable, checkAllowances]);

  /** What an edit is compared with (Android loadedHasPin / loadedAccess). */
  const rememberStored = useCallback((profile: EditableProfile) => {
    loadedHasPin.current = profile.hasPin;
    loadedAccess.current = accessOf(profile);
    setLoadedName(profile.name);
    setLoadedAvatar(profile.avatarEmoji || null);
    setAllowable(canHaveAllowances(profile));
  }, []);

  /** The form as the profile is stored. */
  const showStored = useCallback((profile: EditableProfile) => {
    rememberStored(profile);
    setName(profile.name);
    setSelectedAvatar(profile.avatarEmoji || null);
    setSelectedAvatarUrl(profile.avatarUrl);
    setAccess(accessOf(profile));
    setPinEnabled(profile.hasPin);
    setPin("");
  }, [rememberStored]);

  useEffect(() => {
    let alive = true;
    loadLibraries();
    getEditableProfileList(session)
      .then(({ profiles, requestsAllowedSupported, farmAvatarsSupported, advisoryAgeSupport }) => {
        if (!alive) return;
        // A server without farm avatars offers none (Android hides the picker too).
        if (farmAvatarsSupported) {
          getAvatarCatalog(session)
            .then(categories => { if (alive) setAvatarCategories(categories.length ? categories : BUNDLED_CATEGORIES); })
            .catch(() => { if (alive) setAvatarCategories(BUNDLED_CATEGORIES); });
        }
        setRequestsSupported(requestsAllowedSupported);
        setAdvisoryAgeSupport(advisoryAgeSupport);
        existing.current = profiles;
        if (!editing) return;
        const profile = profiles.find(candidate => candidate.id === profileId);
        if (!profile) {
          setLoadError(new PlainError("Profile not found"));
          return;
        }
        showStored(profile);
        setLoadError(null);
      })
      // Create: the list is only a best-effort duplicate pre-check; the server still enforces it.
      .catch(cause => { if (alive && editing) setLoadError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [editing, loadLibraries, profileId, showStored, session, attempt]);

  /**
   * After a save with no clear answer, as Android reloads: the form takes what is stored, before
   * anything more is changed against values that may no longer be there.
   */
  async function readAgain() {
    try {
      const { profiles } = await getEditableProfileList(session);
      const stored = profiles.find(candidate => candidate.id === profileId);
      if (!stored) throw new PlainError("Profile not found");
      existing.current = profiles;
      showStored(stored);
      staleProfile.current = false;
      setError("Silo didn't confirm the change. This is what is saved now: check it before saving again.");
    } catch (cause) {
      setError(errorText(cause, "Silo didn't confirm the change, and the profile couldn't be read again. Press Save Changes to read it."));
    }
  }

  /** The button is disabled while busy, and a PIN question may have closed over it: focus would be nowhere. */
  function releaseSave() {
    setSubmitting(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".profile-form-submit")?.focus());
  }

  async function submit() {
    if (submitting) return;
    if (staleProfile.current) {
      setSubmitting(true);
      await readAgain();
      releaseSave();
      return;
    }
    if (!name.trim()) return setError("Profile name is required");
    if (hasProfileNamed(existing.current, name, profileId)) return setError("A profile with this name already exists");
    // Create needs 4 digits once a PIN is on; edit allows blank to keep the stored PIN.
    const pinInvalid = editing ? pin.length > 0 && pin.length !== 4 : pin.length !== 4;
    if (pinEnabled && pinInvalid) return setError("PIN must be 4 digits");
    const assignable = libraries.kind === "loaded" ? libraries.libraries.map(library => library.id) : null;
    if (needsLibrary(access, editing ? loadedAccess.current : null, assignable)) return setError(CHOOSE_A_LIBRARY_MESSAGE);

    setSubmitting(true);
    setError(null);
    try {
      if (editing && profileId) {
        // A new PIN sets it; turning off a stored PIN clears it (PATCH null); otherwise omit.
        const patch: Record<string, unknown> = { name, ...updateAccessFields(access, loadedAccess.current, assignable, requestsSupported, advisoryAgeSupport) };
        if (selectedAvatar !== loadedAvatar) patch.avatar = selectedAvatar;
        if (pinEnabled && pin) patch.pin = pin;
        else if (!pinEnabled && loadedHasPin.current) patch.pin = null;
        await run(manager => updateProfile(session, manager, profileId, patch));
      } else {
        const body = { name, avatar: selectedAvatar, pin: pinEnabled ? pin : null, ...createAccessFields(access, requestsSupported, advisoryAgeSupport) };
        await run(manager => createProfile(session, manager, body));
      }
      if (shownRef.current) onDone(access.isChild);
    } catch (cause) {
      if (editing && saveMayHaveHappened(cause)) {
        staleProfile.current = true;
        await readAgain();
      } else {
        setError(profileErrorMessage(cause, editing ? "Couldn't update the profile." : "Couldn't create the profile."));
      }
      releaseSave();
    }
  }

  if (loadError) {
    return (
      <main className="content-screen profile-selection-screen">
        <LoadError title="Couldn't load this profile" cause={loadError} busy={loading} onRetry={() => { setLoading(true); setAttempt(value => value + 1); }} />
      </main>
    );
  }
  if (loading) return <LoadingState label="Loading profile" />;

  if (allowancesOpen && profileId && allowanceSupport.current) {
    return (
      <AllowedTitlesPage
        session={session}
        run={run}
        profileId={profileId}
        profileName={loadedName}
        serverCollections={allowanceSupport.current.serverCollections}
        onClose={() => { setAllowancesOpen(false); setLeftAllowances(true); }}
      />
    );
  }

  return (
    <ProfileForm
      state={{
        title: editing ? "Edit Profile" : "New Profile",
        subtitle: editing ? "Pick a look and update this profile." : "Pick a look for this profile.",
        name,
        serverUrl: session.serverUrl,
        selectedAvatar,
        selectedAvatarUrl,
        avatarCategories,
        browsedCategory,
        initialAvatar: loadedAvatar,
        access,
        requestsSupported,
        libraries,
        advisoryAgeSupport,
        allowances: allowable ? allowances : "hidden",
        focusAllowances: leftAllowances,
        pinEnabled,
        pin,
        pinHelper: editing ? "New 4-Digit PIN (leave blank to keep)" : "4-Digit PIN",
        submitLabel: editing ? "Save Changes" : "Create Profile",
        isSubmitting: submitting,
        error
      }}
      callbacks={{
        onNameChanged: value => { setName(value); setError(null); },
        onAvatarCategoryOpened: setBrowsedCategory,
        onAvatarSelected: ref => { setSelectedAvatar(ref); setSelectedAvatarUrl(undefined); },
        onChildToggled: child => { setAccess(current => withChild(current, child)); setError(null); },
        onContentRatingSelected: rating => setAccess(current => ({ ...current, maxContentRating: rating, ratingTouched: true })),
        onLibraryRestrictionsToggled: restricted => {
          setAccess(current => ({ ...current, libraryRestrictionsEnabled: restricted, librariesTouched: true }));
          setError(null);
        },
        onLibraryToggled: (id, allowed) => { setAccess(current => withLibrary(current, id, allowed)); setError(null); },
        onRequestsToggled: allowed => setAccess(current => withRequests(current, allowed)),
        onRetryLibraries: loadLibraries,
        onAdvisoryAgeSelected: age => setAccess(current => ({ ...current, maxAdvisoryAge: age })),
        onRequireAgeToggled: required => setAccess(current => ({ ...current, requireAdvisoryAge: required })),
        onQualitySelected: quality => setAccess(current => ({ ...current, maxPlaybackQuality: quality })),
        onOpenAllowances: () => setAllowancesOpen(true),
        onCheckAllowances: checkAllowances,
        onPinToggled: enabled => { setPinEnabled(enabled); if (!enabled) setPin(""); },
        onPinChanged: value => { setPin(value.replace(/\D/g, "").slice(0, 4)); setError(null); },
        onSubmit: () => void submit(),
        onCancel
      }}
    />
  );
}
