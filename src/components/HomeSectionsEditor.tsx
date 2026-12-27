import { useEffect, useRef, useState, type ReactElement } from "react";
import { getHomeRails, getLibraries } from "../api/silo";
import { loadHomeLayout, newRowId, resetHomeLayout, saveHomeLayout, type HomeLayout } from "../api/homeLayout";
import { loadHomeSwitches, saveHomeSwitch, type HomeSwitch, type HomeSwitchKey } from "../api/homeSwitches";
import { menuLibraries } from "../core/audiobooksShown";
import { cachedHomeRails, storeHomeRails } from "../core/homeRailsCache";
import { customRow, hiddenTwin, onPage, type NewRow } from "../core/newRow";
import { arrangeHomeRails, followedBy, isEmptyEdit, readHomeSectionLayout, retainedOrder, withEdit, writeHomeSectionLayout, type HomeRow, type HomeRowEdit } from "../core/homeSections";
import type { HomeRail, Session, SiloLibrary } from "../types";
import { AddRowPicker } from "./AddRowPicker";
import { ConfirmDialog } from "./ConfirmDialog";
import { MoreIcon, SettingsGlyph } from "./icons";

function isBackKey(event: KeyboardEvent) {
  return ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;
}

const NO_EDIT: HomeRowEdit = { hidden: {} };
const LOAD_FAILED = "Silo couldn't load these rows. Try again when the server is reachable.";
const SAVE_FAILED = "Couldn't save the rows. They are shown as the server has them.";
const SWITCH_FAILED = "Couldn't save that setting. It is shown as the server has it.";
const CHANGED_ELSEWHERE = "These rows were changed on another device. Check them and make your change again.";

type EditorRow = { id: string; title: string; visible: boolean; detail: string; custom?: boolean };
/** What is open over the editor: Add Row, a row's options, or a question before something is removed. */
type Overlay = { kind: "add" } | { kind: "options"; id: string } | { kind: "delete"; id: string } | { kind: "reset" };
/** What the profile's own rows allow, beyond moving and hiding (#595); none for a layout kept on this TV. */
type ProfileActions = {
  ready: boolean;
  picker: (close: () => void) => ReactElement;
  onDelete: (id: string) => void;
  onReset: () => void;
};
const isReading = (library: SiloLibrary) => /^(e-?books?|books?|comics?|manga)$/.test(library.type.trim());
type EditorProps = { session: Session; onClose: () => void };
/** The pages down the left: Home (no `id`), then each library's Recommended page (#396). */
type Pages = { list: { id?: number; name: string }[]; selected?: number; onSelect: (id?: number) => void };

/** The rows of Home and of each library's Recommended page, kept on the server for the profile (#324, #396). */
export function HomeSectionsEditor({ session, onClose }: EditorProps) {
  const [layout, setLayout] = useState<HomeLayout | null | undefined>(undefined);
  const [rows, setRows] = useState<HomeRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [resetting, setResetting] = useState(false);
  /** For a press that comes before the reset is drawn. */
  const resettingNow = useRef(false);
  const [libraries, setLibraries] = useState<SiloLibrary[]>([]);
  const [page, setPage] = useState<{ libraryId?: number }>({});
  // The rows as the server last had them, and what has been changed since: presses made while a
  // save is on its way go together in the next one.
  const confirmed = useRef<HomeRow[]>([]);
  const pending = useRef(NO_EDIT);
  /** The rows on screen, for a second press that comes before they are drawn. */
  const shown = useRef<HomeRow[]>([]);
  shown.current = rows;
  const saving = useRef(false);
  /** Leaving the page (Done, or another page) once its last save has landed. */
  const leaving = useRef<(() => void) | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    let current = true;
    setLayout(undefined);
    setFailed(false);
    setNotice("");
    loadHomeLayout(session, page.libraryId).then(next => {
      if (!current) return;
      confirmed.current = next?.rows ?? [];
      setRows(confirmed.current);
      setLayout(next);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [session, page]);

  useEffect(() => {
    let current = true;
    // Without the libraries the editor still arranges Home.
    getLibraries(session).then(next => { if (current) setLibraries(menuLibraries(next)); }).catch(() => undefined);
    return () => { current = false; };
  }, [session]);

  const [switches, setSwitches] = useState<HomeSwitch[]>([]);
  /** The switches as the server last had them, how often each was changed, and the saves in turn. */
  const confirmedSwitches = useRef(new Map<HomeSwitchKey, boolean>());
  const switchEdits = useRef(new Map<HomeSwitchKey, number>());
  const switchSaves = useRef(Promise.resolve());
  const switchesUnsaved = useRef(0);
  /** Counts the reads of Home after a switch was saved: only the newest one is kept. */
  const homeReads = useRef(0);
  useEffect(() => {
    let current = true;
    loadHomeSwitches(session).then(next => {
      if (!current) return;
      next.forEach(entry => confirmedSwitches.current.set(entry.key, entry.on));
      setSwitches(next);
    });
    return () => { current = false; };
  }, [session]);

  if (layout === null) return <LocalEditor session={session} onClose={onClose} />;

  function setSwitch(key: HomeSwitchKey, on: boolean) {
    const edit = (switchEdits.current.get(key) ?? 0) + 1;
    switchEdits.current.set(key, edit);
    const show = (value: boolean) => setSwitches(now => now.map(entry => entry.key === key ? { ...entry, on: value } : entry));
    leaving.current = null;
    setWaiting(false);
    setNotice("");
    show(on);
    switchesUnsaved.current += 1;
    switchSaves.current = switchSaves.current.then(async () => {
      const result = await saveHomeSwitch(session, key, on);
      if (result.on != null) confirmedSwitches.current.set(key, result.on);
      switchesUnsaved.current -= 1;
      // Not awaited: the next switch must not wait for Home to be read.
      if (result.saved) readHomeAgain();
      if (!alive.current) return;
      // A later press on this switch has the last word.
      if (result.saved || switchEdits.current.get(key) !== edit) { finishLeaving(); return; }
      show(confirmedSwitches.current.get(key)!);
      stay(SWITCH_FAILED);
    });
  }

  /** The server builds Home's rows with the switches applied, so the TV's copy is read again. */
  function readHomeAgain() {
    if (!cachedHomeRails(session)) return;
    const read = ++homeReads.current;
    getHomeRails(session).then(rails => { if (read === homeReads.current) storeHomeRails(session, rails); }).catch(() => undefined);
  }

  async function saveAll(from: HomeLayout) {
    if (saving.current) return;
    saving.current = true;
    let problem = "";
    while (!isEmptyEdit(pending.current)) {
      const edit = pending.current;
      pending.current = NO_EDIT;
      try {
        const result = await saveHomeLayout(session, { ...from, rows: confirmed.current }, edit, page.libraryId);
        confirmed.current = result.rows;
        if (result.outcome === "saved") continue;
        problem = CHANGED_ELSEWHERE;
      } catch {
        problem = SAVE_FAILED;
        const now = await loadHomeLayout(session, page.libraryId).catch(() => null);
        if (now) confirmed.current = now.rows;
      }
      // Later presses were made on rows that never came to be.
      pending.current = NO_EDIT;
    }
    saving.current = false;
    if (!alive.current) return;
    setRows(confirmed.current);
    if (problem) stay(problem);
    else finishLeaving();
  }

  /** A save was refused: the editor stays open and says so. */
  function stay(problem: string) {
    leaving.current = null;
    setWaiting(false);
    setNotice(problem);
  }

  /** Leaves, if that was asked for, once no row or switch is still being saved. */
  function finishLeaving() {
    if (saving.current || switchesUnsaved.current) return;
    setWaiting(false);
    const leave = leaving.current;
    leaving.current = null;
    leave?.();
  }

  function leave(next: () => void) {
    if (!saving.current && !switchesUnsaved.current) { next(); return; }
    leaving.current = next;
    setWaiting(true);
  }

  function commit(edit: HomeRowEdit) {
    // An edit made now would be built on rows the reset is about to replace.
    if (!layout || resettingNow.current) return;
    leaving.current = null;
    setWaiting(false);
    setNotice("");
    shown.current = withEdit(shown.current, edit);
    setRows(shown.current);
    pending.current = followedBy(pending.current, edit);
    void saveAll(layout);
  }

  function add(added: NewRow) {
    const current = shown.current;
    if (resettingNow.current || onPage(added, current)) return;
    const hidden = hiddenTwin(added, current);
    if (hidden) commit({ hidden: { [hidden.id]: false } });
    else commit({ hidden: {}, added: [customRow(added, current, newRowId())] });
  }

  function reset() {
    // Changes still waiting would be saved over the reset.
    pending.current = NO_EDIT;
    resettingNow.current = true;
    setResetting(true);
    setNotice("");
    const libraryId = page.libraryId;
    resetHomeLayout(session, libraryId).then(() => {
      if (!alive.current) return;
      resettingNow.current = false;
      setResetting(false);
      setPage({ libraryId });
    }).catch(() => {
      if (!alive.current) return;
      resettingNow.current = false;
      setResetting(false);
      setNotice(SAVE_FAILED);
    });
  }

  const library = libraries.find(entry => entry.id === page.libraryId);
  const cached = page.libraryId == null ? cachedHomeRails(session) : undefined;
  const detail = (row: HomeRow) => {
    if (row.hidden) return "Hidden";
    if (page.libraryId != null) return "Visible";
    const count = cached?.find(rail => rail.id === row.id)?.items.length;
    return count ? itemCount(count) : "Shown when it has something in it";
  };
  return (
    <EditorView
      // Moving starts off on each page.
      key={page.libraryId ?? "home"}
      pages={libraries.length ? {
        list: [{ name: "Home" }, ...libraries],
        selected: page.libraryId,
        // Choosing the open page again reads it again after a failure.
        onSelect: id => { if (!resettingNow.current && (id !== page.libraryId || failed)) leave(() => setPage({ libraryId: id })); }
      } : undefined}
      heading={library?.name}
      busy={resetting}
      rows={layout ? rows.map(row => ({ id: row.id, title: row.title, visible: !row.hidden, detail: detail(row), custom: row.custom })) : null}
      actions={{
        ready: Boolean(layout) && !failed && !resetting && !waiting,
        picker: close => (
          <AddRowPicker session={session} pageName={library?.name ?? "Home"} rows={rows} notice={notice || undefined}
            libraries={(library ? [library] : libraries).filter(entry => !isReading(entry))} onAdd={add} onClose={close} />
        ),
        onDelete: id => { const row = shown.current.find(entry => entry.id === id && entry.custom); if (row) commit({ hidden: {}, removed: [row] }); },
        onReset: reset
      }}
      switches={page.libraryId == null ? switches : []}
      onSwitch={setSwitch}
      message={failed ? LOAD_FAILED : layout ? "There are no rows to arrange here." : undefined}
      footer={waiting ? "Saving..." : notice || undefined}
      note="Saved to this profile, on all its devices."
      onMove={ids => commit({ order: ids, hidden: {} })}
      onToggle={id => { const row = rows.find(entry => entry.id === id); if (row) commit({ hidden: { [id]: !row.hidden } }); }}
      // A second press leaves without waiting; the save carries on.
      onClose={() => { if (waiting) onClose(); else leave(onClose); }}
    />
  );
}

const itemCount = (count: number) => `${count} item${count === 1 ? "" : "s"}`;

function LocalEditor({ session, onClose }: EditorProps) {
  const [rails, setRails] = useState<HomeRail[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [layout, setLayout] = useState(() => readHomeSectionLayout(session));

  useEffect(() => {
    let alive = true;
    getHomeRails(session).then(next => alive && setRails(next)).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [session]);

  const arranged = arrangeHomeRails(rails ?? [], layout, true);

  function commit(next: typeof layout) {
    setLayout(next);
    writeHomeSectionLayout(session, next);
  }

  return (
    <EditorView
      rows={rails && arranged.map(rail => ({ id: rail.id, title: rail.title, visible: !layout.hidden.includes(rail.id), detail: itemCount(rail.items.length) }))}
      message={failed ? LOAD_FAILED : rails ? "Home has no populated rows to arrange yet." : undefined}
      note="Saved on this TV: this server can't keep Home rows for a profile."
      onMove={ids => commit({ ...layout, order: retainedOrder(ids, layout.order) })}
      onToggle={id => commit({ ...layout, hidden: layout.hidden.includes(id) ? layout.hidden.filter(entry => entry !== id) : [...layout.hidden, id] })}
      onClose={onClose}
    />
  );
}

/** `rows` is null until they are read. `message` stands in for the rows when there are none. */
function EditorView({ pages, heading, rows, actions, busy, switches = [], onSwitch, message, footer, note, onMove, onToggle, onClose }: {
  pages?: Pages;
  /** The library whose Recommended page this is; none for Home. */
  heading?: string;
  rows: EditorRow[] | null;
  actions?: ProfileActions;
  /** A reset is on its way: no edits and no other page until it is answered. */
  busy?: boolean;
  /** Home's own on/off choices (#518), under its rows. */
  switches?: HomeSwitch[];
  onSwitch?: (key: HomeSwitchKey, on: boolean) => void;
  message?: string;
  footer?: string;
  note?: string;
  onMove: (ids: string[]) => void;
  onToggle: (id: string) => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);

  const focusLater = (selector: string) =>
    requestAnimationFrame(() => requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(selector)?.focus()));
  const moreOf = (id: string) => `[data-rail-id='${CSS.escape(id)}'] [data-row-more]`;

  /** Closes what is open over the editor, with focus back on the control that opened it. */
  function dismiss() {
    if (!overlay) return;
    setOverlay(null);
    focusLater(overlay.kind === "add" ? "[data-add-row]" : overlay.kind === "reset" ? "[data-reset-rows]" : moreOf(overlay.id));
  }
  // Back closes what is open over the editor first.
  closeRef.current = overlay ? dismiss : onClose;

  useEffect(() => {
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>("[data-page-selected='true'], [data-home-done]")?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const arranged = rows ?? [];
  const overlayRow = overlay && "id" in overlay ? arranged.find(row => row.id === overlay.id) : undefined;

  // The row whose options are open was deleted elsewhere.
  useEffect(() => {
    if (!overlay || !("id" in overlay) || overlayRow) return;
    setOverlay(null);
    focusLater("[data-home-done]");
  });

  function moveToEnd(id: string, top: boolean) {
    const ids = arranged.map(row => row.id).filter(entry => entry !== id);
    onMove(top ? [id, ...ids] : [...ids, id]);
    setOverlay(null);
    focusLater(moreOf(id));
  }

  function remove(id: string) {
    const index = arranged.findIndex(row => row.id === id);
    const neighbour = arranged[index + 1] ?? arranged[index - 1];
    actions?.onDelete(id);
    setOverlay(null);
    focusLater(neighbour ? moreOf(neighbour.id) : "[data-home-done]");
  }

  function reset() {
    actions?.onReset();
    setOverlay(null);
    // Reset is switched off until the page has loaded again.
    focusLater("[data-home-done]");
  }

  const resetCard = actions ? (
    <div className="home-sections-card home-sections-reset">
      <span className="home-sections-text"><small>Removes your custom order, hidden rows, and pinned rows for this page.</small></span>
      <button data-tv-focusable="true" data-reset-rows className="home-sections-button" disabled={!actions.ready} onClick={() => setOverlay({ kind: "reset" })}>Reset to Server Default</button>
    </div>
  ) : null;

  const switchCards = switches.map(entry => (
    <div className="home-sections-card home-sections-row" key={entry.key}>
      <span className="home-sections-text">
        <strong>{entry.label}</strong>
        <small>{entry.description}</small>
      </span>
      <button data-tv-focusable="true" aria-label={`${entry.label}, ${entry.on ? "On" : "Off"}`} aria-pressed={entry.on} className="home-sections-button" onClick={() => onSwitch?.(entry.key, !entry.on)}>{entry.on ? "On" : "Off"}</button>
    </div>
  ));

  function move(id: string, offset: number) {
    const ids = arranged.map(row => row.id);
    const index = ids.indexOf(id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    onMove(ids);
    const direction = target === 0 ? "down" : target === ids.length - 1 ? "up" : offset < 0 ? "up" : "down";
    requestAnimationFrame(() => requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-rail-id='${CSS.escape(id)}'] [data-move='${direction}']`)?.focus()));
  }

  return (
    <>
    <div className="home-sections-editor" data-modal={overlay ? undefined : "true"} ref={rootRef}>
      {pages ? (
        <div className="home-sections-pages">
          {pages.list.map(entry => (
            <button key={entry.id ?? "home"} data-tv-focusable="true" data-page-selected={entry.id === pages.selected} aria-pressed={entry.id === pages.selected} disabled={busy}
              className="home-sections-button home-sections-page" onClick={() => pages.onSelect(entry.id)}>
              <span>{entry.name}</span>{entry.id === pages.selected ? <b aria-hidden="true">✓</b> : null}
            </button>
          ))}
        </div>
      ) : null}
      <div className="home-sections-column">
        <h1>Home Sections</h1>
        <p className="home-sections-eyebrow">HOME SECTIONS</p>
        <div className="home-sections-card home-sections-head">
          <span className="home-sections-text">
            <strong>{heading ?? "Home"}</strong>
            <small>{editing ? "Move rows into your preferred order." : heading ? "Choose which rows appear in Recommended." : "Choose which rows appear on Home."}</small>
          </span>
          {actions ? <button data-tv-focusable="true" data-add-row className="home-sections-button" disabled={!actions.ready} onClick={() => setOverlay({ kind: "add" })}>Add Row</button> : null}
          <button data-tv-focusable="true" className="home-sections-button" disabled={busy || arranged.length < 2} onClick={() => setEditing(value => !value)}>{editing ? "Done Editing" : "Edit"}</button>
          <button data-tv-focusable="true" data-home-done className="home-sections-button" onClick={onClose}>Done</button>
        </div>
        {arranged.length === 0 ? <p className="home-sections-message">{message ?? "Loading Home sections..."}</p> : null}
        {arranged.length === 0 && rows ? <>{switchCards}{resetCard}</> : null}
        {arranged.length === 0 && footer ? <p className="home-sections-footer">{footer}</p> : null}
        {arranged.length > 0 ? (
          <>
            <div className="home-sections-list">
              {arranged.map(({ id, title, visible, detail, custom }, index) => {
                return (
                  <div className="home-sections-card home-sections-row" key={id} data-rail-id={id}>
                    <span className="home-sections-text" style={{ opacity: visible ? 1 : 0.42 }}>
                      <span className="home-sections-name"><strong>{title}</strong>{custom ? <em>Yours</em> : null}</span>
                      <small>{detail}</small>
                    </span>
                    {editing ? (
                      <>
                        <button data-tv-focusable="true" data-move="up" aria-label={`Move ${title} earlier`} className="home-sections-button compact" disabled={busy || index === 0} onClick={() => move(id, -1)}><SettingsGlyph name="up" className="home-sections-icon" /></button>
                        <button data-tv-focusable="true" data-move="down" aria-label={`Move ${title} later`} className="home-sections-button compact" disabled={busy || index === arranged.length - 1} onClick={() => move(id, 1)}><SettingsGlyph name="down" className="home-sections-icon" /></button>
                      </>
                    ) : null}
                    <button data-tv-focusable="true" aria-label={`${visible ? "Hide" : "Show"} ${title}`} className="home-sections-button compact" disabled={busy} onClick={() => onToggle(id)}><SettingsGlyph name={visible ? "eye" : "eyeoff"} className="home-sections-icon" /></button>
                    <button data-tv-focusable="true" data-row-more aria-label={`${title}, More options`} className="home-sections-button compact" disabled={busy} onClick={() => setOverlay({ kind: "options", id })}><MoreIcon /></button>
                  </div>
                );
              })}
              {switchCards}
              {resetCard}
            </div>
            <p className="home-sections-footer">{footer ?? `${editing ? "Use the arrow buttons to move rows." : "Open eye: visible. Closed eye: hidden."} ${note ?? ""}`}</p>
          </>
        ) : null}
      </div>
    </div>
    {overlay?.kind === "add" && actions ? actions.picker(dismiss) : null}
    {overlay?.kind === "options" && overlayRow ? (
      <div className="details-more-scrim home-sections-scrim" data-modal="true" onClick={dismiss}>
        <div className="details-more home-sections-options" role="dialog" aria-label={overlayRow.title} onClick={event => event.stopPropagation()}>
          <h2>{overlayRow.title}</h2>
          <button data-tv-focusable="true" autoFocus={arranged[0] !== overlayRow} className="home-sections-button" disabled={arranged[0] === overlayRow} onClick={() => moveToEnd(overlayRow.id, true)}>Move to Top</button>
          <button data-tv-focusable="true" autoFocus={arranged[0] === overlayRow} className="home-sections-button" disabled={arranged[arranged.length - 1] === overlayRow} onClick={() => moveToEnd(overlayRow.id, false)}>Move to Bottom</button>
          {actions && overlayRow.custom ? (
            <button data-tv-focusable="true" autoFocus={arranged.length === 1} className="home-sections-button" disabled={!actions.ready} onClick={() => setOverlay({ kind: "delete", id: overlayRow.id })}>Delete Row</button>
          ) : null}
          {/* A lone row with nothing to delete has no move to make: the remote still needs somewhere to be. */}
          {arranged.length === 1 && !(overlayRow.custom && actions?.ready) ? (
            <button data-tv-focusable="true" autoFocus className="home-sections-button" onClick={dismiss}>Close</button>
          ) : null}
        </div>
      </div>
    ) : null}
    {overlay?.kind === "delete" && overlayRow ? (
      <div className="home-sections-scrim">
        <ConfirmDialog title={`Delete "${overlayRow.title}"?`} body="The row is removed from this page. The titles in it stay in your libraries."
          confirm="Delete Row" onConfirm={() => remove(overlayRow.id)} onCancel={dismiss} />
      </div>
    ) : null}
    {overlay?.kind === "reset" ? (
      <div className="home-sections-scrim">
        <ConfirmDialog title="Reset to Server Default?" body="This restores the server’s default rows and order for your profile."
          confirm="Reset Layout" onConfirm={reset} onCancel={dismiss} />
      </div>
    ) : null}
    </>
  );
}
