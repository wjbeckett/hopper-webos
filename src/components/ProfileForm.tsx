import { useEffect, useRef, useState, type ReactNode } from "react";
import { AvatarPicture } from "./AvatarPicture";
import type { AssignableLibrary } from "../api/silo";
import { isTvHiddenMediaType } from "../core/tvMediaTypes";
import { presetRef, profileAvatarText, profileAvatarUrl, shownCategory, type AvatarCategory } from "../core/profileAvatars";
import { ADVISORY_AGES, playbackQualityOptions, contentRatingLabel, contentRatingOptions, ratingCeilingCaption, type AccessLimits, type AdvisoryAgeSupport } from "../core/profileAccess";

/** Assignable libraries as the form shows them (Android AssignableLibraries). */
export type LibrariesState =
  | { kind: "loading" }
  | { kind: "loaded"; libraries: AssignableLibrary[] }
  | { kind: "failed"; message: string; retrying: boolean };

/** The Allowed titles row: hidden without a stored limit or server support; "failed" offers to ask again. */
export type AllowancesEntry = "hidden" | "available" | "failed" | "retrying";

export type ProfileFormState = {
  title: string;
  subtitle: string;
  name: string;
  serverUrl: string;
  /** The avatar's reference, and the server's address for it until another is picked. */
  selectedAvatar: string | null;
  selectedAvatarUrl?: string;
  /** The avatars to pick from; empty where the server has none (#323). */
  avatarCategories: AvatarCategory[];
  /** The category opened; null shows the one the profile's avatar is in. */
  browsedCategory: string | null;
  /** The avatar the form opened with. */
  initialAvatar: string | null;
  access: AccessLimits;
  /** Show the "Allow requests" switch: the server has it (#172). */
  requestsSupported?: boolean;
  libraries: LibrariesState;
  /** Which advisory-age members the server takes (#597). */
  advisoryAgeSupport: AdvisoryAgeSupport;
  allowances: AllowancesEntry;
  /** Back from the Allowed titles page: focus returns to its row rather than the name. */
  focusAllowances?: boolean;
  pinEnabled: boolean;
  pin: string;
  pinHelper: string;
  submitLabel: string;
  isSubmitting: boolean;
  error: string | null;
};

export type ProfileFormCallbacks = {
  onNameChanged: (value: string) => void;
  onAvatarCategoryOpened: (id: string) => void;
  /** Null takes the avatar off, leaving the name's initial. */
  onAvatarSelected: (ref: string | null) => void;
  onChildToggled: (child: boolean) => void;
  onContentRatingSelected: (rating: string | null) => void;
  onLibraryRestrictionsToggled: (restricted: boolean) => void;
  onLibraryToggled: (id: number, allowed: boolean) => void;
  onRequestsToggled?: (allowed: boolean) => void;
  onRetryLibraries: () => void;
  onAdvisoryAgeSelected: (age: number | null) => void;
  onRequireAgeToggled: (required: boolean) => void;
  onQualitySelected: (quality: string | null) => void;
  onOpenAllowances: () => void;
  onCheckAllowances: () => void;
  onPinToggled: (enabled: boolean) => void;
  onPinChanged: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
};

/** Allowlist rows under "Choose libraries"; ebook-like libraries are hidden on TV (Android visibleOnTv). */
function LibraryChoices({ state, callbacks }: { state: ProfileFormState; callbacks: ProfileFormCallbacks }) {
  const libraries = state.libraries;
  if (libraries.kind === "loading") return <small className="profile-form-caption">Loading libraries…</small>;
  if (libraries.kind === "failed") {
    return (
      <div className="profile-form-retry">
        <small className="profile-form-caption">{`Couldn't load libraries. ${libraries.message}`.trim()}</small>
        {/* Stays mounted while retrying so focus doesn't jump. */}
        <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => { if (!libraries.retrying) callbacks.onRetryLibraries(); }}>
          {libraries.retrying ? "Loading…" : "↻ Try Again"}
        </button>
      </div>
    );
  }
  const shown = libraries.libraries.filter(library => !isTvHiddenMediaType(library.type));
  if (!shown.length) return <small className="profile-form-caption">No libraries are available to assign.</small>;
  return (
    <div className="profile-form-libraries">
      {shown.map(library => {
        const allowed = state.access.allowedLibraryIds.includes(library.id);
        return (
          <button
            key={library.id}
            type="button"
            data-tv-focusable="true"
            role="checkbox"
            aria-checked={allowed}
            className={`browse-panel-row ${allowed ? "selected" : ""}`}
            onClick={() => callbacks.onLibraryToggled(library.id, !allowed)}
          >
            <span className="browse-panel-check">{allowed ? "✓" : ""}</span>
            <span>{library.name}</span>
            <span className="browse-panel-direction">{allowed ? "Allowed" : "Not allowed"}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A list or grid of choices over the form. It opens on the choice in use, and Back closes it. */
function ChoiceDialog({ title, className, onClose, children }: { title: string; className: string; onClose: () => void; children: ReactNode }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div className={`details-more ${className}`} role="dialog" aria-label={title} onClick={event => event.stopPropagation()}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Choice({ label, selected, onSelect }: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      data-tv-focusable="true"
      autoFocus={selected}
      aria-pressed={selected}
      className={`profile-form-segment ${selected ? "selected" : ""}`}
      onClick={onSelect}
    >
      {label}
    </button>
  );
}

export function ProfileForm({ state, callbacks }: { state: ProfileFormState; callbacks: ProfileFormCallbacks }) {
  const nameRef = useRef<HTMLInputElement>(null);
  const preview = profileAvatarUrl(state.serverUrl, state.selectedAvatar, state.selectedAvatarUrl);
  const category = shownCategory(state.avatarCategories, state.browsedCategory, state.initialAvatar);
  const access = state.access;
  const [choosing, setChoosing] = useState<"rating" | "age" | null>(null);
  const ratingRef = useRef<HTMLButtonElement>(null);
  const ageRef = useRef<HTMLButtonElement>(null);
  const allowancesRef = useRef<HTMLButtonElement>(null);

  // Initial focus: the name field (Android focuses the form on entry), or the row just returned from.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (state.focusAllowances && allowancesRef.current) allowancesRef.current.focus();
      else nameRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  function closeDialog() {
    const row = choosing === "rating" ? ratingRef : ageRef;
    setChoosing(null);
    requestAnimationFrame(() => row.current?.focus());
  }

  return (
    <main className="content-screen profile-form-screen">
      <header className="profile-form-header">
        <div>
          <h1>{state.title}</h1>
          <p>{state.subtitle}</p>
        </div>
        {callbacks.onCancel ? (
          <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={callbacks.onCancel}>
            × Cancel
          </button>
        ) : null}
      </header>
      <div className="profile-form-body">
        <aside className="profile-form-preview" aria-hidden="true">
          <span className="profile-avatar-large">
            <AvatarPicture key={preview} url={preview} text={profileAvatarText(state.selectedAvatar, state.name)} />
          </span>
          <strong>{state.name.trim() || "Your Name"}</strong>
          <span className="profile-form-badges">
            {state.pinEnabled ? <span>🔒 PIN</span> : null}
            {access.isChild ? <span>Child</span> : null}
          </span>
          <small>Your tile will look like this.</small>
        </aside>
        <div className="profile-form">
          {category ? (
            <section className="profile-form-section">
              <h2>Avatar</h2>
              <div className="profile-form-chips profile-form-avatar-categories">
                {state.avatarCategories.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    data-tv-focusable="true"
                    aria-pressed={option === category}
                    className={`library-view-tab ${option === category ? "active" : ""}`}
                    onClick={() => callbacks.onAvatarCategoryOpened(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="profile-form-avatar-grid">
                {category.presets.map(preset => {
                  const ref = presetRef(preset.id);
                  const selected = ref === state.selectedAvatar;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-tv-focusable="true"
                      aria-pressed={selected}
                      aria-label={preset.label}
                      className={`profile-form-avatar ${selected ? "selected" : ""}`}
                      onClick={() => {
                        callbacks.onAvatarCategoryOpened(category.id);
                        callbacks.onAvatarSelected(selected ? null : ref);
                      }}
                    >
                      <img src={profileAvatarUrl(state.serverUrl, ref)} alt="" />
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          <section className="profile-form-section">
            <h2>Name</h2>
            <input
              ref={nameRef}
              data-tv-focusable="true"
              className="profile-form-input"
              value={state.name}
              maxLength={50}
              placeholder="Profile name"
              aria-label="Profile name"
              onChange={event => callbacks.onNameChanged(event.target.value)}
            />
          </section>

          <section className="profile-form-section">
            <div className="profile-form-section-head">
              <h2>PIN (optional)</h2>
              {state.pinEnabled ? (
                <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => {
                  callbacks.onPinToggled(false);
                  // The button goes away, so focus moves on rather than falling to the page (#135): to the
                  // Child Profile switch below the PIN field, not the field itself, because focusing a text
                  // field opens the TV's keyboard. Up reaches the PIN field.
                  requestAnimationFrame(() => document.querySelector<HTMLElement>(".profile-form .profile-form-switch")?.focus());
                }}>
                  × Remove
                </button>
              ) : null}
            </div>
            <input
              data-tv-focusable="true"
              className="profile-form-input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={state.pin}
              placeholder={state.pinHelper}
              aria-label={state.pinHelper}
              // Typing a PIN turns it on, as Android's PIN field does.
              onChange={event => {
                const digits = event.target.value.replace(/\D/g, "").slice(0, 4);
                if (!state.pinEnabled && digits) callbacks.onPinToggled(true);
                callbacks.onPinChanged(digits);
              }}
            />
          </section>

          <button
            type="button"
            data-tv-focusable="true"
            role="switch"
            aria-checked={access.isChild}
            className="profile-form-switch"
            onClick={() => callbacks.onChildToggled(!access.isChild)}
          >
            <span>
              <strong>Child Profile</strong>
              <small>Fills in kid-friendly limits below</small>
            </span>
            <span className={`profile-form-toggle ${access.isChild ? "on" : ""}`} aria-hidden="true" />
          </button>

          <section className="profile-form-panel">
            <h3>Content rating</h3>
            <button ref={ratingRef} type="button" data-tv-focusable="true" className="profile-form-switch" onClick={() => setChoosing("rating")}>
              <span><strong>Maximum rating</strong></span>
              <span>{contentRatingLabel(access.maxContentRating)}</span>
            </button>
            <small className="profile-form-caption">{ratingCeilingCaption(access.maxContentRating)}</small>

            {state.advisoryAgeSupport !== "none" ? (
              <>
                <h3>Advisory age</h3>
                <button ref={ageRef} type="button" data-tv-focusable="true" className="profile-form-switch" onClick={() => setChoosing("age")}>
                  <span><strong>Maximum advisory age</strong></span>
                  <span>{access.maxAdvisoryAge ?? "No limit"}</span>
                </button>
                {state.advisoryAgeSupport === "limitAndRequire" && access.maxAdvisoryAge !== null ? (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    role="switch"
                    aria-checked={access.requireAdvisoryAge}
                    className="profile-form-switch"
                    onClick={() => callbacks.onRequireAgeToggled(!access.requireAdvisoryAge)}
                  >
                    <span><strong>Hide titles without an advisory age</strong></span>
                    <span className={`profile-form-toggle ${access.requireAdvisoryAge ? "on" : ""}`} aria-hidden="true" />
                  </button>
                ) : null}
              </>
            ) : null}

            <h3>Maximum playback quality</h3>
            <div className="profile-form-ladder">
              {playbackQualityOptions(access.maxPlaybackQuality).map(option => (
                <button
                  key={option.label}
                  type="button"
                  data-tv-focusable="true"
                  aria-pressed={option.value === access.maxPlaybackQuality}
                  className={`profile-form-segment ${option.value === access.maxPlaybackQuality ? "selected" : ""}`}
                  onClick={() => callbacks.onQualitySelected(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {state.allowances !== "hidden" ? (
              <>
                <h3>Allowed titles</h3>
                {state.allowances !== "available" ? <small className="profile-form-caption">Silo couldn’t check whether you can allow individual titles.</small> : null}
                <button
                  ref={allowancesRef}
                  type="button"
                  data-tv-focusable="true"
                  className="profile-form-switch"
                  onClick={state.allowances === "available" ? callbacks.onOpenAllowances : callbacks.onCheckAllowances}
                >
                  <span>
                    <strong>{state.allowances === "available" ? "Allowed titles" : state.allowances === "retrying" ? "Loading…" : "↻ Try Again"}</strong>
                    {state.allowances === "available" ? <small>Titles it can watch above its saved limit</small> : null}
                  </span>
                  <span aria-hidden="true">›</span>
                </button>
              </>
            ) : null}

            <h3>Libraries</h3>
            <div className="profile-form-ladder">
              {([[false, "All libraries"], [true, "Choose libraries"]] as const).map(([restricted, label]) => (
                <button
                  key={label}
                  type="button"
                  data-tv-focusable="true"
                  aria-pressed={access.libraryRestrictionsEnabled === restricted}
                  className={`profile-form-segment ${access.libraryRestrictionsEnabled === restricted ? "selected" : ""}`}
                  onClick={() => callbacks.onLibraryRestrictionsToggled(restricted)}
                >
                  {label}
                </button>
              ))}
            </div>
            {access.libraryRestrictionsEnabled ? <LibraryChoices state={state} callbacks={callbacks} /> : null}
          </section>

          {state.requestsSupported ? (
            <button
              type="button"
              data-tv-focusable="true"
              role="switch"
              aria-checked={access.requestsAllowed}
              className="profile-form-switch"
              onClick={() => callbacks.onRequestsToggled?.(!access.requestsAllowed)}
            >
              <span>
                <strong>Allow requests</strong>
                <small>Can request titles that aren't in the library</small>
              </span>
              <span className={`profile-form-toggle ${access.requestsAllowed ? "on" : ""}`} aria-hidden="true" />
            </button>
          ) : null}

          {state.error ? <div className="error" role="alert">{state.error}</div> : null}
          <button
            type="button"
            data-tv-focusable="true"
            className="tv-button profile-form-submit"
            disabled={state.isSubmitting}
            onClick={callbacks.onSubmit}
          >
            ✓ {state.isSubmitting ? "Saving..." : state.submitLabel}
          </button>
        </div>
      </div>
      {choosing === "rating" ? (
        <ChoiceDialog title="Maximum rating" className="profile-rating-dialog" onClose={closeDialog}>
          {contentRatingOptions(access.maxContentRating).map(option => (
            <Choice key={option.label} label={option.label} selected={option.value === access.maxContentRating}
              onSelect={() => { callbacks.onContentRatingSelected(option.value); closeDialog(); }} />
          ))}
        </ChoiceDialog>
      ) : null}
      {choosing === "age" ? (
        <ChoiceDialog title="Maximum advisory age" className="profile-age-dialog" onClose={closeDialog}>
          <Choice label="No limit" selected={access.maxAdvisoryAge === null} onSelect={() => { callbacks.onAdvisoryAgeSelected(null); closeDialog(); }} />
          <div className="profile-age-grid">
            {ADVISORY_AGES.map(age => (
              <Choice key={age} label={String(age)} selected={access.maxAdvisoryAge === age}
                onSelect={() => { callbacks.onAdvisoryAgeSelected(age); closeDialog(); }} />
            ))}
          </div>
        </ChoiceDialog>
      ) : null}
    </main>
  );
}
