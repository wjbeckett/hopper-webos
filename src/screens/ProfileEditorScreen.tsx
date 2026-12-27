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
  rebaseAccess,
  updateAccessFields,
  withRequests,
  withChild,
  withLibrary,
  type AccessLimits,
  type AdvisoryAgeSupport
} from "../core/profileAccess";
import type { Session } from "../types";
import { PlainError } from "../api/errors";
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
  /** A save ended without a clear answer: read the profile again before working out the next one. */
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
  const loadedName = useRef("");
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
    loadedName.current = profile.name;
    loadedAccess.current = accessOf(profile);
    setLoadedAvatar(profile.avatarEmoji || null);
    setAllowable(canHaveAllowances(profile));
  }, []);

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
        rememberStored(profile);
        setName(profile.name);
        setSelectedAvatar(profile.avatarEmoji || null);
        setSelectedAvatarUrl(profile.avatarUrl);
        setAccess(accessOf(profile));
        setPinEnabled(profile.hasPin);
        setLoadError(null);
      })
      // Create: the list is only a best-effort duplicate pre-check; the server still enforces it.
      .catch(cause => { if (alive && editing) setLoadError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [editing, loadLibraries, profileId, rememberStored, session, attempt]);

  async function submit() {
    if (submitting) return;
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
      // What is saved: the form, with anything it didn't change brought up to date below.
      let form = { name, access, avatar: selectedAvatar, pinEnabled };
      let loadedPicture = loadedAvatar;
      if (editing && profileId) {
        if (staleProfile.current) {
          const stored = (await getEditableProfileList(session)).profiles.find(candidate => candidate.id === profileId);
          if (!stored) throw new PlainError("Profile not found");
          form = {
            name: name === loadedName.current ? stored.name : name,
            access: rebaseAccess(access, loadedAccess.current, accessOf(stored)),
            avatar: selectedAvatar === loadedAvatar ? stored.avatarEmoji || null : selectedAvatar,
            pinEnabled: !pin && pinEnabled === loadedHasPin.current ? stored.hasPin : pinEnabled
          };
          loadedPicture = stored.avatarEmoji || null;
          rememberStored(stored);
          setName(form.name);
          setAccess(form.access);
          if (selectedAvatar === loadedAvatar) setSelectedAvatarUrl(stored.avatarUrl);
          setSelectedAvatar(form.avatar);
          setPinEnabled(form.pinEnabled);
          staleProfile.current = false;
        }
        // A new PIN sets it; turning off a stored PIN clears it (PATCH null); otherwise omit.
        const patch: Record<string, unknown> = { name: form.name, ...updateAccessFields(form.access, loadedAccess.current, assignable, requestsSupported, advisoryAgeSupport) };
        if (form.avatar !== loadedPicture) patch.avatar = form.avatar;
        if (form.pinEnabled && pin) patch.pin = pin;
        else if (!form.pinEnabled && loadedHasPin.current) patch.pin = null;
        await run(manager => updateProfile(session, manager, profileId, patch));
      } else {
        const body = { name, avatar: selectedAvatar, pin: pinEnabled ? pin : null, ...createAccessFields(access, requestsSupported, advisoryAgeSupport) };
        await run(manager => createProfile(session, manager, body));
      }
      onDone(form.access.isChild);
    } catch (cause) {
      if (saveMayHaveHappened(cause)) staleProfile.current = true;
      setError(profileErrorMessage(cause, editing ? "Couldn't update the profile." : "Couldn't create the profile."));
      setSubmitting(false);
      // The PIN question closes while Save is still disabled, which leaves focus nowhere.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".profile-form-submit")?.focus());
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
        profileName={name}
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
