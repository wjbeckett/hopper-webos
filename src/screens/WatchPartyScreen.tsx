import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import QRCode from "qrcode";
import { accessRefused } from "../api/errors";
import { backdropUrl, getCatalogItem } from "../api/silo";
import { serverPlaybackFeatures, WATCH_PARTY_PLAYBACK_FEATURES } from "../api/playback";
import { errorStatus, watchPartyUsable, type RoomSnapshot, type SelectionMode, type Suggestion, type WatchPartyCapabilities } from "../api/watchParty";
import { JoinCodeDialog } from "../components/JoinCodeDialog";
import { placeRailItem } from "../navigation/spatial";
import { WatchPartyPicker, type PartyPickMode } from "../components/WatchPartyPicker";
import { PartyBallot, PartySuggestionStrip, SuggestionMenu } from "../components/WatchPartySuggestions";
import { episodeLabel } from "../core/episodeLabel";
import {
  changeTitle,
  chooseSelectionMode,
  currentParty,
  endParty,
  hostParty,
  joinParty,
  knownCapabilities,
  lastEnded,
  leaveParty,
  partyCapabilities,
  queueSuggestion,
  removeSuggestion,
  returnEveryoneToLobby,
  setGuestPolicy,
  setLobbyReady,
  startForEveryone,
  stageTitle,
  startSuggestion,
  subscribeParty,
  voteFor,
  type PartyEnded,
  type PartyState
} from "../core/watchParty";
import {
  avatarIndex,
  connectionLabel,
  displayCode,
  inviteUrl,
  lobbyBanner,
  lobbyHero,
  lobbyHint,
  managedBySelf,
  memberName,
  partyErrorText,
  playbackControlRows,
  presenceSummary,
  primaryAction,
  seatOrder,
  secondaryAction,
  seatState,
  seatStatus,
  suggestionRights,
  voteWinner
} from "../core/watchPartyLobby";
import type { Session, SiloItem } from "../types";

const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];
const isBack = (event: KeyboardEvent) => BACK_KEYS.includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;
/** LG remote Play and Play/Pause. */
const isPlayKey = (event: KeyboardEvent) => event.keyCode === 415 || event.key === "MediaPlay" || event.key === "MediaPlayPause";

function useParty(): PartyState | null {
  return useSyncExternalStore(subscribeParty, currentParty);
}

/**
 * Watch Party (#329): the hub when this TV isn't in a party (start one, or join with a code),
 * else the party's lobby. Laid out as Android TV's TvWatchPartyHubScreen and
 * TvWatchPartyLobbyScreen, which follow tvOS. Leaving the screen keeps the party; the
 * profile menu's Watch Party comes back to it.
 */
/** What opening the party's player needs: the room's title, and the room as it was then. */
export type PartyWatch = { item: SiloItem; room: RoomSnapshot };

export function WatchPartyScreen({ session, onWatch }: { session: Session; onWatch: (watch: PartyWatch) => void }) {
  const party = useParty();
  const [ended, setEnded] = useState<PartyEnded | null>(lastEnded);
  useEffect(() => subscribeParty(() => setEnded(lastEnded())), []);
  if (party) return <PartyLobby key={party.proof.roomId} session={session} party={party} onWatch={onWatch} />;
  return <PartyHub session={session} ended={ended} />;
}

function PartyHub({ session, ended }: { session: Session; ended: PartyEnded | null }) {
  const [caps, setCaps] = useState<WatchPartyCapabilities | undefined>(() => knownCapabilities(session));
  const [checking, setChecking] = useState(!caps);
  const [probeFailed, setProbeFailed] = useState(false);
  const [busy, setBusy] = useState<"host" | "join" | null>(null);
  const [error, setError] = useState("");
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinError, setJoinError] = useState("");
  const hostRef = useRef<HTMLButtonElement>(null);
  const joinRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);

  const check = () => {
    setChecking(true);
    partyCapabilities(session, true)
      .then(next => { setCaps(next); setProbeFailed(false); })
      .catch(() => setProbeFailed(true))
      .finally(() => setChecking(false));
  };
  // Every visit asks again, as Android and tvOS do: the server can turn Watch Party off at any time.
  useEffect(check, [session]);

  const available = !!caps && watchPartyUsable(caps);
  const canHost = available && !!caps?.stagedSelection;

  useEffect(() => {
    if (joinOpen) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest(".party-hub-actions")) return;
      (canHost ? hostRef.current : available ? joinRef.current : retryRef.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [canHost, available, checking, joinOpen]);

  const host = async () => {
    if (busy || !canHost) return;
    setBusy("host");
    setError("");
    try {
      await hostParty(session);
    } catch (cause) {
      setError(partyErrorText(errorStatus(cause), "Couldn't create the party. Try again."));
      setBusy(null);
    }
  };

  const join = async (code: string) => {
    if (busy) return;
    setBusy("join");
    setJoinError("");
    try {
      await joinParty(session, code);
    } catch (cause) {
      const status = errorStatus(cause);
      setJoinError(status === 404 ? "No Watch Party uses that code." : status === 409 ? "That Watch Party has ended." : partyErrorText(status, "Couldn't join. Check the code and try again."));
      setBusy(null);
    }
  };

  let banner: { text: string; warning?: boolean } | null = null;
  if (error) banner = { text: error, warning: true };
  else if (checking && !caps) banner = { text: "Checking Watch Party support…" };
  else if (probeFailed && !caps) banner = { text: "Couldn't check whether this server supports Watch Party.", warning: true };
  else if (caps && caps.state !== "available") banner = { text: "This server doesn't support Watch Party yet." };
  else if (caps && !caps.allowed) banner = { text: "Watch Party is not available for this profile on this server." };
  else if (caps && !available) banner = { text: "This server doesn't support Watch Party yet." };

  return (
    <main className="watch-party-screen party-hub">
      <div className="party-hub-pitch">
        <div className="party-eyebrow">Watch Party</div>
        <h1>Watch something<br />together</h1>
        <p>Pick a title, share the code, and everyone's playback stays in step.</p>
        {ended ? <div className="party-banner">{endedText(ended)}</div> : null}
        {banner ? <div className={`party-banner ${banner.warning ? "warning" : ""}`} role={banner.warning ? "alert" : undefined}>{banner.text}</div> : null}
      </div>
      <div className="party-hub-actions">
        <div className="party-hub-section">
          <div className="party-eyebrow">Host</div>
          {available && !canHost ? <p className="party-caption">This server can't host a Watch Party. You can still join one.</p> : (
            <button ref={hostRef} type="button" data-tv-focusable="true" className="tv-button party-hub-button" aria-disabled={!canHost || !!busy} onClick={() => void host()}>
              {busy === "host" ? "Starting your party…" : "Start a party"}
            </button>
          )}
        </div>
        <div className="party-hub-section">
          <div className="party-eyebrow">Join</div>
          <button ref={joinRef} type="button" data-tv-focusable="true" className="tv-button secondary party-hub-button" aria-disabled={!available || !!busy}
            onClick={() => { if (available && !busy) { setJoinError(""); setJoinOpen(true); } }}>Join with a code</button>
          {!available ? (
            <button ref={retryRef} type="button" data-tv-focusable="true" className="tv-button secondary party-hub-button" aria-disabled={checking} onClick={() => { if (!checking) check(); }}>Check again</button>
          ) : null}
        </div>
      </div>
      {joinOpen ? (
        <JoinCodeDialog busy={busy === "join"} error={joinError} onJoin={code => void join(code)}
          onClose={() => { setJoinOpen(false); setJoinError(""); requestAnimationFrame(() => joinRef.current?.focus()); }} />
      ) : null}
    </main>
  );
}

function endedText(ended: PartyEnded): string {
  if (ended.reason === "replaced") return "This profile joined the Watch Party on another device.";
  if (ended.reason === "lost") return "Lost connection to the party.";
  return "The Watch Party has ended.";
}

type Modal = null | "options" | "invite" | "confirm-end" | "confirm-leave";

/**
 * The lobby over a running party player (#329), as Android TV and tvOS do it: Back in the player
 * opens it while the player keeps going underneath. Return to playback and Back close it. Leave,
 * End and Return everyone to lobby act through the room, which the player follows. Once the title
 * has ended under it (`playbackEnded`), the host's main button is Return everyone to lobby and a
 * guest has none, as on Android TV.
 */
export function WatchPartyOverPlayer({ session, playbackEnded, onClose }: { session: Session; playbackEnded: boolean; onClose: () => void }) {
  const party = useParty();
  const close = useRef(onClose);
  close.current = onClose;
  // Back closes the layer unless one of the lobby's own layers is up: those take Back first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isBack(event)) return;
      if (document.querySelector(".party-over-player [data-modal='true'], .party-over-player .party-picker")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  if (!party) return null;
  return (
    <div className="party-over-player">
      <PartyLobby key={party.proof.roomId} session={session} party={party} playbackEnded={playbackEnded} onWatch={() => close.current()} onReturnToPlayback={() => close.current()} />
    </div>
  );
}

function PartyLobby({ session, party, onWatch, onReturnToPlayback, playbackEnded = false }: { session: Session; party: PartyState; onWatch: (watch: PartyWatch) => void; onReturnToPlayback?: () => void; playbackEnded?: boolean }) {
  const room = party.room;
  const caps = knownCapabilities(session);
  const [staged, setStaged] = useState<SiloItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [modal, setModal] = useState<Modal>(null);
  /** The picker: a host-pick host's pick ("stage", or "replace" while playing), everyone else's suggestion. */
  const [picking, setPicking] = useState<PartyPickMode | null>(null);
  /** The selection a replacing pick was opened over. */
  const pickedOver = useRef(0);
  /** Back from a replacing pick, or a refused one, returns to Choose something else. */
  const returnToReplace = useRef(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);

  // The capability document decides what the lobby offers; read it if this sign-in hasn't yet.
  const [, setCapsLoaded] = useState(0);
  useEffect(() => {
    if (caps) return;
    partyCapabilities(session).then(() => setCapsLoaded(count => count + 1)).catch(() => undefined);
  }, [session, caps]);

  /**
   * The title the catalog refused this profile (#549, silo-android#1419). Only a later answer from
   * the server clears it: no answer says nothing about access.
   */
  const [refusedId, setRefusedId] = useState<string | null>(null);
  const unavailable = !!room.selectedContentId && refusedId === room.selectedContentId;

  useEffect(() => {
    const id = room.selectedContentId;
    if (!id) { setStaged(null); return; }
    let alive = true;
    getCatalogItem(session, id, room.selectedLibraryId)
      .then(item => {
        if (!alive) return;
        setStaged(item);
        setRefusedId(current => (current === id ? null : current));
      })
      .catch(cause => {
        if (!alive) return;
        setStaged(null);
        if (accessRefused(cause)) setRefusedId(id);
      });
    return () => { alive = false; };
  }, [session, room.selectedContentId, room.selectedLibraryId]);

  // Into the party's player (#329), once the server can keep everyone together on one file.
  const watch = async () => {
    const current = currentParty()?.room ?? room;
    if (current.phase !== "playing" || !current.selectedContentId || !current.selectedFileId) return;
    // A title this profile can't open: the lobby's warning says so.
    if (refusedRef.current === current.selectedContentId) return;
    let refused = false;
    try {
      const features = await serverPlaybackFeatures(session);
      if (!WATCH_PARTY_PLAYBACK_FEATURES.every(feature => features.includes(feature))) {
        setError("This Silo server can't keep a Watch Party in sync on this TV. Update the server to watch together.");
        return;
      }
      const contentId = current.selectedContentId;
      const item = staged?.Id === contentId ? staged : await getCatalogItem(session, contentId, current.selectedLibraryId).catch(cause => {
        if (accessRefused(cause)) { refused = true; setRefusedId(contentId); }
        throw cause;
      });
      const latest = currentParty()?.room;
      if (!latest || latest.phase !== "playing" || latest.selectedContentId !== current.selectedContentId) return;
      onWatch({ item, room: latest });
    } catch {
      if (!refused) setError("Couldn't open the party's title. Try again.");
    }
  };
  const refusedRef = useRef(refusedId);
  refusedRef.current = refusedId;
  const watchRef = useRef(watch);
  watchRef.current = watch;
  // When the room starts playing, or moves to another title while playing, everyone goes to the
  // player, as on Android TV. Opening the lobby while it plays (Back from the player) doesn't.
  const seen = useRef({ phase: room.phase, revision: room.selectionRevision });
  useEffect(() => {
    const before = seen.current;
    seen.current = { phase: room.phase, revision: room.selectionRevision };
    if (room.phase === "playing" && (before.phase !== "playing" || before.revision !== room.selectionRevision)) void watchRef.current();
  }, [room.phase, room.selectionRevision]);

  const suggestions = party.suggestions;
  const primary = primaryAction(room, caps, suggestions, playbackEnded, unavailable);
  const rights = suggestionRights(room, caps, party.votesKnown);
  const winner = room.selectionMode === "vote" ? voteWinner(suggestions) : null;
  const connected = party.connection === "open";
  const reconnecting = party.connection === "reconnecting";
  const manages = managedBySelf(room);

  // Entry focus goes to the one action that matters now, and follows it when it changes
  // while the viewer is still on the old one (a pick lands, the capability read answers).
  // The screen that opened the lobby may still move focus for a moment after it goes, so entry
  // asks again a little later, until the viewer presses a key.
  const primaryKind = primary.kind;
  const moved = useRef(false);
  /** The suggestion card focused last, by position, for the focus recovery when cards go. */
  const lastIndex = useRef(-1);
  useEffect(() => {
    const onKey = () => { moved.current = true; returnToReplace.current = false; };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => {
    if (modal || picking || menuFor) return;
    const claim = () => {
      const active = document.activeElement;
      const onPrimary = active instanceof HTMLElement && active.classList.contains("party-primary");
      const inLobby = active instanceof HTMLElement && !!active.closest(".party-lobby");
      if (moved.current && inLobby && !onPrimary) return;
      // Focus lost with a card the viewer was on: the card recovery below puts it on a neighbour.
      if (moved.current && !inLobby && lastIndex.current >= 0 && document.querySelector(".party-suggestions [data-tv-focusable='true']")) return;
      // A guest whose title has ended, or who can't see it (#549), has no primary button: the row's
      // next one (Suggest a title), else Party options, as on Android TV.
      const fallback = playbackEnded || unavailable
        ? document.querySelector<HTMLElement>(".party-lobby-buttons [data-tv-focusable='true']") ?? document.querySelector<HTMLElement>(".party-options-button")
        : null;
      const replace = returnToReplace.current ? document.querySelector<HTMLElement>(".party-replace") : null;
      (replace ?? primaryRef.current ?? fallback ?? document.querySelector<HTMLElement>(".party-lobby [data-tv-focusable='true']"))?.focus();
    };
    const frame = requestAnimationFrame(claim);
    const later = window.setTimeout(() => { if (!moved.current) claim(); }, 300);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(later); };
  }, [primaryKind, modal, picking, menuFor]);

  const run = async (action: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(partyErrorText(errorStatus(cause), fallback));
    } finally {
      setBusy(false);
    }
  };

  const onPrimary = () => {
    switch (primary.kind) {
      case "start":
        if (winner) void run(() => startSuggestion(winner), `Couldn't start ${winner.title}.`);
        else void run(startForEveryone, "Couldn't start. Check the room and try again.");
        break;
      case "return-to-playback": if (onReturnToPlayback) onReturnToPlayback(); else void watch(); break;
      case "return-to-lobby": void run(returnEveryoneToLobby, "Couldn't return everyone to the lobby."); break;
      case "choose-title": openPicker("stage"); break;
      case "waiting-for-votes": if (rights.canSuggest) openPicker("suggest"); break;
      case "ready": if (!setLobbyReady(!primary.isReady)) setError("Couldn't reach the party. Try again in a moment."); break;
      default: break;
    }
  };

  // The remote's Play starts when Start is showing, as on Android TV.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (modal || picking || menuFor || !isPlayKey(event) || primary.kind !== "start") return;
      event.preventDefault();
      onPrimary();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function openPicker(kind: PartyPickMode) {
    moved.current = false;
    pickedOver.current = room.selectionRevision;
    setPicking(kind);
  }

  const vote = (suggestion: Suggestion) => void run(() => voteFor(suggestion, !suggestion.votedByMe), "Couldn't vote.");
  const queue = (suggestion: Suggestion) => void run(() => queueSuggestion(suggestion), `Couldn't queue ${suggestion.title}.`);
  const openMenu = (suggestion: Suggestion) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMenuFor(suggestion.id);
  };
  const closeMenu = () => {
    setMenuFor(null);
    const back = opener.current;
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus();
      else (primaryRef.current ?? document.querySelector<HTMLElement>(".party-lobby [data-tv-focusable='true']"))?.focus();
    });
  };
  // A replacing pick belongs to the title it was opened over: once the party has left it, or this
  // viewer no longer picks, the picker closes and nothing is sent.
  const mayReplace = secondaryAction(room, primary) === "choose-something-else";
  useEffect(() => {
    if (picking === "replace" && (!mayReplace || room.selectionRevision !== pickedOver.current)) { moved.current = false; setPicking(null); }
  }, [picking, mayReplace, room.selectionRevision]);
  const menuSuggestion = menuFor ? suggestions.find(suggestion => suggestion.id === menuFor) ?? null : null;
  // The suggestion went away (removed, promoted) while its menu was open.
  useEffect(() => { if (menuFor && !menuSuggestion) closeMenu(); });

  // Up from the lobby's buttons goes to the suggestions, which sit across the screen from them;
  // the nearest control up there would be Party options. Focus lands on the card used last.
  const lastCard = useRef<string | null>(null);
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const card = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(".party-suggestion") : null;
      if (card) lastCard.current = card.dataset.suggestionId ?? null;
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);
  // A card that goes away under focus (removed here or by someone else, or promoted) leaves
  // nothing focused: focus goes to the card now in its place, else the one before, else the
  // lobby's main button.
  useEffect(() => {
    const active = document.activeElement;
    const cards = Array.from(document.querySelectorAll<HTMLElement>(".party-suggestions [data-tv-focusable='true']"));
    if (active instanceof HTMLElement && active.closest(".party-suggestions")) {
      lastIndex.current = Math.max(0, cards.indexOf(active));
      return;
    }
    // On anything else in the lobby, a lost focus is no card's to recover.
    if (active instanceof HTMLElement && active !== document.body && active.closest(".party-lobby")) lastIndex.current = -1;
    if (modal || picking || menuFor) return;
    if (active && active !== document.body && (active as HTMLElement).isConnected) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const target = (lastIndex.current >= 0 ? cards[Math.min(lastIndex.current, cards.length - 1)] : undefined)
        ?? primaryRef.current ?? document.querySelector<HTMLElement>(".party-lobby [data-tv-focusable='true']");
      target?.focus({ preventScroll: true });
      if (target?.closest(".party-suggestions")) placeRailItem(target);
    });
    return () => cancelAnimationFrame(frame);
  });

  const upToSuggestions = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowUp") return;
    const cards = Array.from(document.querySelectorAll<HTMLElement>(".party-suggestions [data-tv-focusable='true']"));
    if (!cards.length) return;
    const target = cards.find(card => card.dataset.suggestionId === lastCard.current) ?? cards[0];
    event.preventDefault();
    event.stopPropagation();
    target.focus({ preventScroll: true });
    placeRailItem(target);
  };

  const openModal = (next: Modal) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModal(next);
  };
  const closeModal = () => {
    setModal(null);
    const back = opener.current;
    requestAnimationFrame(() => back?.focus());
  };

  // The host's Choose a title: the picker takes the screen until a pick lands or Back leaves it.
  // Back returns focus to the lobby's one action.
  const closePicker = () => {
    moved.current = false;
    returnToReplace.current = picking === "replace";
    setPicking(null);
  };
  // The picker closes first and the party's title goes on; a refused change is told in a notice.
  const send = (item: SiloItem) => {
    const selection = { contentId: item.Id, libraryId: item.LibraryId };
    closePicker();
    if (picking === "replace") void run(() => changeTitle(selection, pickedOver.current, item.Name), "");
    else void run(() => stageTitle(selection), "Couldn't choose this title. Try again.");
  };
  if (picking) return <WatchPartyPicker session={session} caps={caps} members={room.members} mode={picking} onClose={closePicker} onChosen={closePicker} onSend={send} />;

  const secondary = secondaryAction(room, primary);
  const hero = lobbyHero(room, suggestions, unavailable);
  const hint = lobbyHint(room, suggestions);
  const voting = room.selectionMode === "vote" && room.phase === "lobby";
  // A vote lobby asks its question; the last title played stays out of it until a new one starts.
  const showsTitle = !!room.selectedContentId && !hero.voteQuestion;
  const dot = connectionLabel(room, connected, reconnecting);
  const banner = error || party.notice || lobbyBanner(room, reconnecting, unavailable);
  const title = hero.title ?? staged?.Name ?? "Loading title…";
  const backdrop = staged && !hero.voteQuestion ? backdropUrl(session, staged) : "";

  return (
    <main className="watch-party-screen party-lobby">
      {backdrop ? <img className="party-backdrop" src={backdrop} alt="" /> : null}
      <div className="party-lobby-shade" />
      <header className="party-lobby-header">
        <span className="party-lobby-name">Watch Party</span>
        <span className={`party-dot ${dot.tone}`}><i aria-hidden="true" />{dot.text}</span>
        <span className="party-header-spacer" />
        <button type="button" data-tv-focusable="true" className="party-code-pill" aria-label={`Party code ${displayCode(room.code)}. Invite friends`}
          onClick={() => openModal("invite")}>{displayCode(room.code)}</button>
        <button type="button" data-tv-focusable="true" className="party-options-button" aria-label="Party options" onClick={() => openModal("options")}>···</button>
      </header>
      <section className="party-lobby-hero">
        <div className="party-eyebrow">{hero.eyebrow}</div>
        <h1 className={unavailable || !(staged || hero.title) ? "loading" : ""}>{title}</h1>
        {showsTitle && staged ? <div className="party-facts">{facts(staged)}</div> : null}
        {showsTitle && hero.supporting ? <div className="party-caption">{hero.supporting}</div> : null}
        {!showsTitle && hero.supporting ? <p className="party-caption">{hero.supporting}</p> : null}
        {showsTitle && staged?.Overview ? <p className="party-overview">{staged.Overview}</p> : null}
        {banner ? <div className="party-banner warning" role="alert">{banner}</div> : null}
      </section>
      {voting ? (
        <PartyBallot session={session} room={room} suggestions={suggestions} votesKnown={party.votesKnown} caps={caps}
          canVote={rights.canVote && connected && !busy} canSuggest={rights.canSuggest}
          onVote={vote} onMenu={openMenu} onSuggest={() => openPicker("suggest")} />
      ) : room.selectionMode === "host_pick" && room.phase === "lobby" && suggestions.length ? (
        <PartySuggestionStrip session={session} room={room} suggestions={suggestions} caps={caps}
          canQueue={rights.canQueue && !busy} onQueue={queue} onMenu={openMenu} />
      ) : null}
      <footer className="party-lobby-footer">
        <div className="party-seats">
          <div className="party-seats-label">Here now <span>· {presenceSummary(room.members, room.phase)}</span></div>
          <div className="party-seat-row">
            {seatOrder(room.members).map(member => {
              const state = seatState(member, room.phase);
              const status = seatStatus(state);
              return (
                <div key={`${member.userId}:${member.profileId}`} className={`party-seat ${state}`}>
                  <span className={`party-avatar tone-${avatarIndex(member, 6)}`} aria-hidden="true">{memberName(member).slice(0, 1).toUpperCase()}</span>
                  <span className="party-seat-name">{memberName(member)}</span>
                  {member.isHost ? <span className="party-seat-tag">HOST</span> : member.isSelf && !status ? <span className="party-seat-status">you</span> : status ? <span className="party-seat-status">{status}</span> : null}
                </div>
              );
            })}
            <button type="button" data-tv-focusable="true" className="party-seat invite" onClick={() => openModal("invite")}>
              <span className="party-avatar" aria-hidden="true">+</span>
              <span className="party-seat-name">Invite</span>
            </button>
          </div>
        </div>
        <div className="party-lobby-actions" onKeyDown={upToSuggestions}>
          <div className="party-lobby-buttons">
            <PrimaryButton kind={primary.kind} isReady={primary.kind === "ready" && primary.isReady} hasSelection={!!room.selectedContentId} winnerTitle={winner?.title}
              disabled={busy || (primary.kind === "start" && !connected)} buttonRef={primaryRef} onClick={onPrimary} />
            {secondary === "change-title" ? (
              <button type="button" data-tv-focusable="true" className="tv-button secondary" aria-disabled={busy}
                onClick={() => { if (!busy) openPicker("stage"); }}>Change title</button>
            ) : secondary === "choose-something-else" ? (
              <button type="button" data-tv-focusable="true" className="tv-button secondary party-replace" aria-disabled={busy || !connected}
                onClick={() => { if (!busy && connected) openPicker("replace"); }}>Choose something else</button>
            ) : secondary === "suggest" && rights.canSuggest ? (
              <button type="button" data-tv-focusable="true" className="tv-button secondary"
                onClick={() => openPicker("suggest")}>{primary.kind === "start" ? "Suggest" : "Suggest a title"}</button>
            ) : null}
          </div>
          {hint ? <div className="party-hint">{hint}</div> : null}
        </div>
      </footer>
      {modal === "options" ? (
        <OptionsDialog room={room} caps={caps} busy={busy} canSwitchMode={rights.canSwitchMode} onClose={closeModal}
          onMode={(mode) => void run(() => chooseSelectionMode(mode), "Couldn't change who chooses.")}
          onPolicy={(policy, guestsCanSeek) => void run(() => setGuestPolicy(policy, guestsCanSeek), "Couldn't change playback controls.")}
          onReturnToLobby={() => { setModal(null); void run(returnEveryoneToLobby, "Couldn't return everyone to the lobby."); }}
          onEnd={() => setModal("confirm-end")}
          onLeave={() => { if (manages) setModal("confirm-leave"); else leaveParty(); }} />
      ) : null}
      {menuSuggestion ? (
        <SuggestionMenu room={room} suggestion={menuSuggestion} caps={caps} busy={busy} onClose={closeMenu}
          onStart={() => { setMenuFor(null); void run(() => startSuggestion(menuSuggestion), `Couldn't start ${menuSuggestion.title}.`); }}
          onQueue={() => { closeMenu(); queue(menuSuggestion); }}
          onRemove={() => { setMenuFor(null); void run(() => removeSuggestion(menuSuggestion), "Couldn't remove the suggestion."); }} />
      ) : null}
      {modal === "invite" ? <InviteDialog session={session} room={room} canShareLink={manages} onClose={closeModal} /> : null}
      {modal === "confirm-end" ? (
        <ConfirmDialog title="End this party for everyone?" body="Everyone leaves the party." confirm="End party" onCancel={closeModal}
          onConfirm={() => { setModal(null); void endParty().catch(() => undefined); }} />
      ) : null}
      {modal === "confirm-leave" ? (
        <ConfirmDialog title="Leave the party?" body="The party ends two minutes after you leave unless you rejoin." confirm="Leave party" onCancel={closeModal}
          onConfirm={() => { setModal(null); leaveParty(); }} />
      ) : null}
    </main>
  );
}

function PrimaryButton({ kind, isReady, hasSelection, winnerTitle, disabled, buttonRef, onClick }: {
  kind: ReturnType<typeof primaryAction>["kind"];
  isReady: boolean;
  hasSelection: boolean;
  /** A vote room's leader: Start names it. */
  winnerTitle?: string;
  disabled: boolean;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  onClick: () => void;
}) {
  let label: string | null = null;
  if (kind === "return-to-playback") label = "Return to playback";
  else if (kind === "return-to-lobby") label = "Return everyone to lobby";
  else if (kind === "start") label = winnerTitle ? `Start ${winnerTitle}` : "Start for everyone";
  else if (kind === "choose-title") label = hasSelection ? "Change title" : "Choose a title";
  else if (kind === "ready") label = isReady ? "Ready ✓" : "I'm ready";
  // A vote room's host with no leader yet gets the way to put a title forward.
  else if (kind === "waiting-for-votes") label = "Suggest a title";
  if (!label) return null;
  return (
    <button ref={buttonRef} type="button" data-tv-focusable="true" className={`tv-button party-primary ${kind === "ready" && isReady ? "secondary" : ""}`}
      aria-disabled={disabled} onClick={() => { if (!disabled) onClick(); }}>{label}</button>
  );
}

function facts(item: SiloItem): string {
  const parts: string[] = [];
  if (item.Type === "Episode" && item.SeriesName) parts.push(item.SeriesName);
  if (item.Type === "Episode" && item.ParentIndexNumber != null && item.IndexNumber != null) parts.push(episodeLabel(item.EpisodeLabels, item.AirDate, `S${item.ParentIndexNumber}:E${item.IndexNumber}`));
  if (item.ProductionYear) parts.push(String(item.ProductionYear));
  const minutes = item.RunTimeTicks ? Math.round(item.RunTimeTicks / 600_000_000) : 0;
  if (minutes) parts.push(minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`);
  return parts.join(" · ");
}

/** A modal's Back: closes it, before the app's own Back handler sees the key. */
function useModalBack(onBack: () => void) {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isBack(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      latest.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

function useFirstFocus(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const frame = requestAnimationFrame(() => ref.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [ref]);
}

function OptionsDialog({ room, caps, busy, canSwitchMode, onClose, onMode, onPolicy, onReturnToLobby, onEnd, onLeave }: {
  room: RoomSnapshot;
  caps: WatchPartyCapabilities | undefined;
  busy: boolean;
  canSwitchMode: boolean;
  onClose: () => void;
  onMode: (mode: SelectionMode) => void;
  onPolicy: (policy: RoomSnapshot["guestControlPolicy"], guestsCanSeek?: boolean) => void;
  onReturnToLobby: () => void;
  onEnd: () => void;
  onLeave: () => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useModalBack(onClose);
  useFirstFocus(first);
  const manages = managedBySelf(room);
  const policyRows = playbackControlRows(room, caps?.partyUpgrades === true);
  const modeRows: Array<[SelectionMode, string]> = [["host_pick", "Host chooses"], ["vote", "Everyone votes"]];
  return (
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div className="details-more party-options" role="dialog" aria-label="Party options" onClick={event => event.stopPropagation()}>
        <h2>Party options</h2>
        {manages ? <>
          {canSwitchMode ? <>
            <div className="party-options-label">Who chooses</div>
            {modeRows.map(([mode, label], index) => (
              <button key={mode} ref={index === 0 ? first : undefined} type="button" data-tv-focusable="true" aria-pressed={room.selectionMode === mode}
                className={`browse-panel-row ${room.selectionMode === mode ? "selected" : ""}`} aria-disabled={busy}
                onClick={() => { if (!busy && room.selectionMode !== mode) onMode(mode); }}>
                <span>{label}</span>{room.selectionMode === mode ? <span className="browse-panel-check" aria-hidden="true">✓</span> : null}
              </button>
            ))}
          </> : null}
          <div className="party-options-label">Playback controls</div>
          {policyRows.map(({ policy, label, selected, current, detail, guestsCanSeek }, index) => (
            <button key={policy} ref={index === 0 && !canSwitchMode ? first : undefined} type="button" data-tv-focusable="true" aria-pressed={selected}
              className={`browse-panel-row ${selected ? "selected" : ""}`} aria-disabled={busy}
              onClick={() => { if (!busy && !current) onPolicy(policy, guestsCanSeek); }}>
              {detail ? <span className="browse-panel-row-copy"><span>{label}</span><small>{detail}</small></span> : <span>{label}</span>}
              {selected ? <span className="browse-panel-check" aria-hidden="true">✓</span> : null}
            </button>
          ))}
          {room.phase === "playing" && caps?.stopPlayback ? (
            <button type="button" data-tv-focusable="true" className="browse-panel-row" aria-disabled={busy} onClick={() => { if (!busy) onReturnToLobby(); }}><span>Return everyone to lobby</span></button>
          ) : null}
          <button type="button" data-tv-focusable="true" className="browse-panel-row destructive" onClick={onEnd}><span>End party for everyone</span></button>
        </> : null}
        <button ref={manages ? undefined : first} type="button" data-tv-focusable="true" className="browse-panel-row destructive" onClick={onLeave}><span>Leave party</span></button>
        <button type="button" data-tv-focusable="true" className="browse-panel-row" onClick={onClose}><span>Close</span></button>
      </div>
    </div>
  );
}

function InviteDialog({ session, room, canShareLink, onClose }: { session: Session; room: RoomSnapshot; canShareLink: boolean; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const [qr, setQr] = useState("");
  useModalBack(onClose);
  useFirstFocus(close);
  const link = canShareLink ? inviteUrl(session.serverUrl, room.invitePath) : "";
  useEffect(() => {
    if (!link) return;
    let alive = true;
    QRCode.toDataURL(link, { width: 320, margin: 2, errorCorrectionLevel: "M" })
      .then(url => { if (alive) setQr(url); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [link]);
  return (
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div className="details-more party-invite" role="dialog" aria-label="Invite friends" onClick={event => event.stopPropagation()}>
        <div className="party-invite-copy">
          <div className="party-eyebrow">Invite friends</div>
          <h2>Join with this code</h2>
          <div className="party-invite-code">{displayCode(room.code)}</div>
          <p className="party-caption">Anyone with a profile on this Silo server can enter it from Watch Party.</p>
          {qr ? <p className="party-caption">Or scan to open the invitation on a phone.</p> : null}
          <button ref={close} type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={onClose}>Close</button>
        </div>
        {qr ? <img className="party-invite-qr" src={qr} alt="Scan to join this party" /> : null}
      </div>
    </div>
  );
}

function ConfirmDialog({ title, body, confirm, onConfirm, onCancel }: {
  title: string;
  body: string;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalBack(onCancel);
  useFirstFocus(cancelRef);
  return (
    <div className="details-more-scrim" data-modal="true" onClick={onCancel}>
      <div className="details-more party-confirm" role="alertdialog" aria-label={title} onClick={event => event.stopPropagation()}>
        <h2>{title}</h2>
        <p className="party-caption">{body}</p>
        <div className="party-confirm-actions">
          <button ref={cancelRef} type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={onCancel}>Cancel</button>
          <button type="button" data-tv-focusable="true" className="tv-button compact destructive" onClick={onConfirm}>{confirm}</button>
        </div>
      </div>
    </div>
  );
}
