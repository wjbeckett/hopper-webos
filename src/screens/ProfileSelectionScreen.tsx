import { useEffect, useRef, useState } from "react";
import { deleteProfile, getHouseholdProfiles, profileErrorMessage, verifyProfilePin, type HouseholdManager } from "../api/silo";
import { errorText, mayPass } from "../api/errors";
import { forgetRecentSearches } from "../core/recentSearches";
import { contentMayTakeFocus, focusFirstContentCard, focusNavigationTarget } from "../navigation/spatial";
import { ADD_TILE, lastUsedProfileId, profileEntryTarget } from "../core/profileEntry";
import type { Session, SiloProfile } from "../types";
import { AvatarPicture } from "../components/AvatarPicture";
import { profileAvatarText, profileAvatarUrl } from "../core/profileAvatars";
import { SignOutDialog } from "../components/ConfirmDialog";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { PinPad } from "../components/PinPad";
import { HouseholdPinEditor, PinScreen } from "../components/HouseholdPin";
import { managerRunner } from "../core/managerSession";
import { serverRegistry } from "../core/serverRegistry";
import { choosingLeavesChild, takePinOffer } from "../core/childLock";
import { ProfileEditorScreen } from "./ProfileEditorScreen";

/** Android householdPrimary(): the primary profile, else the only one. */
function householdPrimary(profiles: SiloProfile[]): SiloProfile | undefined {
  return profiles.find(profile => profile.isPrimary) ?? (profiles.length === 1 ? profiles[0] : undefined);
}

type PinAsk = { id: number; stale: HouseholdManager; answer: (renewed: HouseholdManager | null) => void };

const isBackKey = (event: KeyboardEvent) =>
  ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;

export function ProfileSelectionScreen({ session, onSelect, onChangeAccount, onSignOut, onActiveProfileDeleted, onLeaveChild, fullScreen = false, startAdding = false, onAddingStarted }: {
  /** Opened from the profile menu's Add Profile (#176): go straight to adding one. */
  startAdding?: boolean;
  /** The add flow has started: the opener clears `startAdding`, so a remount doesn't start it again. */
  onAddingStarted?: () => void;
  /** The deleted profile was this device's selection; its token is now dead server-side. */
  onActiveProfileDeleted?: () => void;
  /** Runs what leaves a child's profile, once the children's PIN is entered where one is set (#450). */
  onLeaveChild: (text: string, action: () => void) => void;
  session: Session;
  onSelect: (profile: SiloProfile, profileToken?: string) => void;
  onChangeAccount: () => void;
  onSignOut: () => void;
  fullScreen?: boolean;
}) {
  const [profiles, setProfiles] = useState<SiloProfile[]>([]);
  const [selected, setSelected] = useState<SiloProfile | null>(null);
  const [pin, setPin] = useState("");
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  /** Why there are no profiles to show. */
  const [loadError, setLoadError] = useState<unknown>(null);
  const [reloadToken, setReloadToken] = useState(0);
  // Manage mode acts as the household primary; null = not managing.
  const [manager, setManager] = useState<HouseholdManager | null>(null);
  // PIN entry is for the primary (to manage) rather than to watch.
  const [pinForManagement, setPinForManagement] = useState(false);
  const [addAfterUnlock, setAddAfterUnlock] = useState(false);
  // Open editor: `{}` = create, `{ profileId }` = edit.
  const [editor, setEditor] = useState<{ profileId?: string } | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<SiloProfile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  /** After a child's profile is saved, once on this TV: offer the children's PIN, then set it (#450). */
  const [pinOffer, setPinOffer] = useState<"ask" | "set" | null>(null);
  /** The account's own name, as Android TV shows it: a session carries its last profile's (#636). */
  const [accountName] = useState(() => {
    const server = serverRegistry.active();
    return server?.accounts.find(account => account.id === server.activeAccountId)?.username || session.username;
  });
  const primary = householdPrimary(profiles);
  const canManage = primary !== undefined;
  // The server wants the primary's PIN again (a saved limit makes its token stale): who is waiting for it.
  const [pinAsk, setPinAsk] = useState<PinAsk | null>(null);
  /** The question still open. An answer to any other, such as a PIN checked after Cancel, is dropped. */
  const openAsk = useRef<PinAsk | null>(null);
  const managerRef = useRef(manager);
  managerRef.current = manager;
  const [run] = useState(() => managerRunner(
    () => managerRef.current,
    stale => new Promise<HouseholdManager | null>(answer => {
      const ask = { id: Date.now() + Math.random(), stale, answer };
      openAsk.current = ask;
      setPinAsk(ask);
    })
  ));

  function answerPinAsk(ask: PinAsk, renewed: HouseholdManager | null) {
    if (openAsk.current !== ask) return;
    openAsk.current = null;
    managerRef.current = renewed;
    setManager(renewed);
    if (!renewed) {
      // Cancel ends the Manage session, as on Android TV: whoever holds the remote may not know the PIN.
      setEditor(null);
      setDeleteCandidate(null);
      requestAnimationFrame(() => requestAnimationFrame(focusFirstContentCard));
    }
    ask.answer(renewed);
    setPinAsk(null);
  }

  async function renewManager(ask: PinAsk, pin: string): Promise<string | null> {
    try {
      const token = await verifyProfilePin(session, ask.stale.profileId, pin);
      answerPinAsk(ask, { ...ask.stale, profileToken: token });
      return null;
    } catch (cause) {
      return errorText(cause, "Couldn't verify the PIN.");
    }
  }

  const pinPrompt = pinAsk ? (
    <PinScreen
      key={pinAsk.id}
      title={primary?.name ?? "Primary profile"}
      text="Enter this PIN to manage profiles"
      step="check"
      checked={false}
      allowShort
      onPin={pin => renewManager(pinAsk, pin)}
      onCancel={() => answerPinAsk(pinAsk, null)}
    />
  ) : null;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getHouseholdProfiles(session)
      .then(result => { if (alive) { setProfiles(result); setLoadError(null); } })
      .catch(cause => {
        if (!alive) return;
        if (profiles.length) setError(errorText(cause, "Couldn't load the profiles again."));
        else setLoadError(cause);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, reloadToken]);

  const addingStarted = useRef(false);
  useEffect(() => {
    if (!startAdding || loading || addingStarted.current || !canManage) return;
    addingStarted.current = true;
    requestAddProfile();
    onAddingStarted?.();
  }, [startAdding, loading, canManage]);

  /** The profile marked "Last used" and focused first, as on Android TV (#550). */
  const lastUsed = lastUsedProfileId(session);
  /** The tile that opened the page open now or just left (an editor, a PIN pad, Add Profile's form): focus goes back to it. */
  const opener = useRef<string | null>(null);

  /** A key has been pressed on this screen: focus is then where the viewer put it. */
  const pressed = useRef(false);
  useEffect(() => {
    const note = () => { pressed.current = true; };
    window.addEventListener("keydown", note, true);
    return () => window.removeEventListener("keydown", note, true);
  }, []);
  useEffect(() => {
    if (loading || loadError || selected || editor || pinOffer) return;
    const frame = requestAnimationFrame(() => {
      // Until the profiles are in, only the buttons under them can take focus. Unless the viewer
      // moved there, the screen is entered at a profile (#636).
      const waiting = !pressed.current && Boolean(document.activeElement?.closest(".profile-selection-actions"));
      if (!waiting && !contentMayTakeFocus()) return;
      // The tile that opened the page just left, else the last used profile, else the first (#550).
      const target = profileEntryTarget(profiles.map(profile => profile.id), opener.current, lastUsed, canManage);
      const tile = target === ADD_TILE
        ? document.querySelector<HTMLElement>(".profile-selection-grid .profile-add-card")
        : target ? document.querySelector<HTMLElement>(`.profile-selection-grid [data-profile-id="${CSS.escape(target)}"]`) : null;
      if (tile) focusNavigationTarget(tile);
      else focusFirstContentCard();
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, loadError, selected, editor, pinOffer, profiles]);

  // Back closes the delete prompt, the editor, then the PIN pad, then leaves manage mode, before the app's Back.
  useEffect(() => {
    // Sign Out's question takes Back itself.
    if (signingOut || pinOffer || pinAsk || (!editor && !selected && !manager)) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event)) return;
      // A dialog or page inside the editor takes Back itself.
      if (editor && document.querySelector('[data-modal="true"], [data-owns-back]')) return;
      // Backspace inside a text field edits the text; only the remote's Back leaves.
      if (event.key === "Backspace" && event.target instanceof HTMLInputElement) {
        event.stopImmediatePropagation();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (deleteCandidate) dismissDelete();
      else if (editor) setEditor(null);
      else if (selected) closePin();
      else setManager(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editor, selected, manager, deleteCandidate, deleting, signingOut, pinOffer, pinAsk]);

  // The PIN pad opens with focus on its first key, both for a profile's PIN and for managing
  // profiles; otherwise focus stayed on the page and the first press went to "‹ Profiles" (#135).
  useEffect(() => {
    if (!selected) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLElement>(".profile-pin-pad button")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [selected?.id, pinForManagement]);

  function closePin() {
    setSelected(null);
    setPin("");
    setError("");
    setPinForManagement(false);
    setAddAfterUnlock(false);
  }

  const manageSessions = useRef(0);

  function startManaging(next: HouseholdManager, thenAdd: boolean) {
    setManager({ ...next, session: ++manageSessions.current });
    if (thenAdd) setEditor({});
  }

  /** Android enterManageMode: verify a PIN-locked primary first. */
  function enterManageMode(thenAdd: boolean) {
    if (!primary) {
      setError("Couldn't find the primary profile needed to manage profiles.");
      return;
    }
    setError("");
    if (primary.hasPin) {
      setSelected(primary);
      setPin("");
      setPinForManagement(true);
      setAddAfterUnlock(thenAdd);
      return;
    }
    startManaging({ profileId: primary.id }, thenAdd);
  }

  /** Closing the prompt hands focus back to the profile's Delete button. */
  function dismissDelete() {
    if (deleting) return;
    const id = deleteCandidate?.id;
    setDeleteCandidate(null);
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-profile-delete="${CSS.escape(id)}"]`)?.focus());
  }

  function keepSignedIn() {
    setSigningOut(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-profile-sign-out]")?.focus());
  }

  /** Android confirmDelete: delete, drop a deleted active selection, reload. */
  async function confirmDelete() {
    const profile = deleteCandidate;
    if (!profile || !manager || deleting) return;
    setDeleting(true);
    setError("");
    try {
      await run(current => deleteProfile(session, current, profile.id));
      forgetRecentSearches(session.serverUrl, session.userId, profile.id);
      if (profile.id === session.profileId) onActiveProfileDeleted?.();
      setReloadToken(token => token + 1);
    } catch (cause) {
      setError(profileErrorMessage(cause, "Couldn't delete the profile."));
      // The question closes with the profile still there: back to its Delete button.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-profile-delete="${CSS.escape(profile.id)}"]`)?.focus());
    } finally {
      setDeleting(false);
      setDeleteCandidate(null);
    }
  }

  function requestAddProfile() {
    if (manager) setEditor({});
    else enterManageMode(true);
  }

  function chooseProfile(profile: SiloProfile) {
    setError("");
    opener.current = profile.id;
    if (manager) {
      setEditor({ profileId: profile.id });
      return;
    }
    const open = () => {
      if (!profile.hasPin) {
        onSelect(profile);
        return;
      }
      setSelected(profile);
      setPin("");
    };
    if (choosingLeavesChild(session.profileId, profile.id)) onLeaveChild("Enter the children's PIN to change profile.", open);
    else open();
  }

  async function submitPin(entered = pin) {
    if (!selected || !entered || verifying) return;
    setVerifying(true);
    setError("");
    try {
      const token = await verifyProfilePin(session, selected.id, entered);
      if (pinForManagement) {
        // The primary is never selected; its token only authorises management.
        const thenAdd = addAfterUnlock;
        closePin();
        startManaging({ profileId: selected.id, profileToken: token }, thenAdd);
        return;
      }
      onSelect(selected, token);
    } catch (cause) {
      setError(errorText(cause, "Couldn't verify the PIN."));
      setPin("");
      // Continue is off again without a PIN: focus goes back to the pad.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".profile-pin-pad button")?.focus());
    } finally {
      setVerifying(false);
    }
  }

  if (editor && manager) {
    return (
      <>
      {pinPrompt}
      <ProfileEditorScreen
        key={editor.profileId ?? "new"}
        session={session}
        run={run}
        profileId={editor.profileId}
        onCancel={() => setEditor(null)}
        onDone={savedChild => {
          setEditor(null);
          // Not from a child's own profile: the PIN is an adult's to set.
          if (savedChild && session.profileIsChild === false && takePinOffer()) setPinOffer("ask");
          setReloadToken(token => token + 1);
        }}
      />
      </>
    );
  }

  if (selected) {
    return (
      <main className={`content-screen profile-selection-screen${fullScreen ? " profile-selection-screen-full" : ""}`}>
        <button data-tv-focusable="true" className="tv-button secondary" onClick={closePin}>‹ Profiles</button>
        <section className="profile-pin-panel">
          <ProfileAvatar serverUrl={session.serverUrl} profile={selected} />
          <h1>{selected.name}</h1>
          <p>{pinForManagement ? "Enter this PIN to manage profiles" : "Enter this profile’s PIN"}</p>
          <PinPad value={pin} busy={verifying} onChange={setPin} onComplete={entered => void submitPin(entered)} />
          {error ? <div className="error">{error}</div> : null}
          <button data-tv-focusable="true" className="tv-button" disabled={!pin || verifying} onClick={() => void submitPin()}>{verifying ? "Checking…" : "Continue"}</button>
        </section>
      </main>
    );
  }

  return (
    <main className={`content-screen profile-selection-screen${fullScreen ? " profile-selection-screen-full" : ""}`}>
      <section className="profile-selection-content">
        <header className="profile-selection-heading">
          <h1>{manager ? "Manage Profiles" : "Who's watching?"}</h1>
          <p>{manager ? "Choose a profile to edit." : `Signed in as ${accountName}`}</p>
        </header>
        {error ? <div className="error">{error}</div> : null}
        {loadError ? (
          <LoadError title="Couldn't load the profiles" cause={loadError} busy={loading} onRetry={() => setReloadToken(token => token + 1)}
            note={mayPass(loadError) ? "You're still signed in." : undefined} />
        ) : loading && !profiles.length ? <LoadingState label="Loading profiles" /> : profiles.length ? (
          <div className="profile-selection-grid">
            {profiles.map(profile => (
              <div key={profile.id} className="profile-selection-cell">
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-profile-id={profile.id}
                  className={`profile-selection-card ${manager ? "managing" : ""}`}
                  aria-label={manager ? `Edit ${profile.name}${profile.id === lastUsed ? ", last used" : ""}` : `${profile.name}${profile.id === lastUsed ? ", last used" : ""}${profile.hasPin ? ", PIN protected" : ""}`}
                  onClick={() => chooseProfile(profile)}
                >
                  <ProfileAvatar serverUrl={session.serverUrl} profile={profile} />
                  {manager ? <span className="profile-edit-badge" aria-hidden="true">✎</span> : null}
                  <strong>{profile.name}</strong>
                  {/* Not while managing, where the Delete buttons need the room (Android TV). */}
                  {profile.id === lastUsed && !manager ? <span className="profile-last-used" aria-hidden="true">Last used</span> : null}
                </button>
                {/* The server never deletes the primary (409 primary_profile_protected), so it isn't offered. */}
                {manager && !profile.isPrimary ? (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    data-profile-delete={profile.id}
                    className="tv-button secondary compact profile-delete-button"
                    aria-label={`Delete ${profile.name}`}
                    onClick={() => setDeleteCandidate(profile)}
                  >
                    🗑 Delete
                  </button>
                ) : null}
              </div>
            ))}
            {canManage ? (
              <button
                type="button"
                data-tv-focusable="true"
                className="profile-selection-card profile-add-card"
                aria-label="Add profile"
                onClick={() => { opener.current = ADD_TILE; onLeaveChild("Enter the children's PIN to add a profile.", requestAddProfile); }}
              >
                <span className="profile-avatar-large" aria-hidden="true">+</span>
                <strong>Add Profile</strong>
              </button>
            ) : null}
          </div>
        ) : <div className="empty-state"><h2>No profiles available</h2></div>}
        <footer className="profile-selection-actions">
          {canManage ? (
            <button
              type="button"
              data-tv-focusable="true"
              className="tv-button secondary compact"
              onClick={() => { opener.current = null; if (manager) setManager(null); else onLeaveChild("Enter the children's PIN to manage profiles.", () => enterManageMode(false)); }}
            >
              {manager ? "Done" : "Manage"}
            </button>
          ) : null}
          <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={onChangeAccount}>Change account</button>
          <button type="button" data-tv-focusable="true" data-profile-sign-out className="tv-button secondary compact" onClick={() => setSigningOut(true)}>Sign out</button>
        </footer>
      </section>
      {deleteCandidate ? (
        // Android TvOptionDialog: Delete profile / Cancel; Back dismisses. Focus starts on Cancel (#441).
        <div className="details-more-scrim" data-modal="true" onClick={() => dismissDelete()}>
          <div className="details-more" role="dialog" aria-label={`Delete ${deleteCandidate.name}`} onClick={event => event.stopPropagation()}>
            <h2>Delete {deleteCandidate.name}?</h2>
            <button
              type="button"
              data-tv-focusable="true"
              className="browse-panel-row"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              <span className="browse-panel-row-copy">
                {deleting ? "Deleting…" : "Delete profile"}
                <small>This cannot be undone.</small>
              </span>
            </button>
            <button type="button" data-tv-focusable="true" autoFocus className="browse-panel-row" disabled={deleting} onClick={() => dismissDelete()}>
              <span>Cancel</span>
            </button>
          </div>
        </div>
      ) : null}
      {pinOffer === "ask" ? (
        <ConfirmDialog
          title="Keep children in their profile?"
          body="A PIN on this TV can be asked for before anyone leaves a child's profile. You can also set it later, in Settings, under Account & Server."
          confirm="Set a PIN"
          cancel="Not now"
          onConfirm={() => setPinOffer("set")}
          onCancel={() => setPinOffer(null)}
        />
      ) : null}
      {pinOffer === "set" ? <HouseholdPinEditor mode="set" onDone={() => setPinOffer(null)} /> : null}
      {pinPrompt}
      {signingOut ? <SignOutDialog onConfirm={() => { setSigningOut(false); onSignOut(); }} onCancel={keepSignedIn} /> : null}
    </main>
  );
}

function ProfileAvatar({ serverUrl, profile }: { serverUrl: string; profile: SiloProfile }) {
  const url = profileAvatarUrl(serverUrl, profile.avatarEmoji, profile.avatarUrl);
  return (
    <span className="profile-avatar-large">
      <AvatarPicture key={url} url={url} text={profileAvatarText(profile.avatarEmoji, profile.name)} />
    </span>
  );
}
