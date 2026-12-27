import { useEffect, useRef, useState, type ReactNode } from "react";
import { pickerFailureText, remotePicker, subscribeRemotePicker, type PickerState, type PickerTitle, type RemotePicker } from "../core/remotePicker";
import { roomsOn, type Room, type RoomsView } from "../core/remoteRooms";
import { formatClock } from "../core/clock";
import { attemptFirstContentFocus } from "../navigation/spatial";
import { virtualKeyboardVisible } from "../platform/keyboard";
import { TransportGlyph } from "./player/TransportGlyph";

const MAX_GROUP_NAME = 80;
/** The server takes this many screens in one request. */
const MAX_GROUP_SCREENS = 16;
const HOLD_MS = 500;
const POINT_MS = 700;

/** A layer over the picker: a held screen or saved group, or the group's editor. */
type Layer =
  | { kind: "room"; id: string }
  | { kind: "group"; id: string }
  | { kind: "editor"; groupId?: string; name: string; rooms: string[] };

const isBack = (event: KeyboardEvent) =>
  ["Escape", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;

/** In a question asked over the picker (a lost connection, a phone, the household PIN), which keeps its keys. */
const askedOverPicker = (element: Element | null) =>
  Boolean(element?.closest("[data-modal='true']:not(.remote-picker)") && !element.closest(".player-shell"));

/** Such a question is up, whether or not it has focus just now. */
const questionUp = () => askedOverPicker(document.activeElement) ||
  Boolean(document.querySelector(".phone-approval-scrim, .connection-lost-scrim, .household-pin"));

/** Calls `run` now, or once no question is up: focus is the question's until it is answered. */
function afterQuestions(run: () => void) {
  if (!questionUp()) { run(); return; }
  const observer = new MutationObserver(() => {
    if (questionUp()) return;
    observer.disconnect();
    run();
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

/** The Devices picker (#526), over whatever is on screen: the player can close or open underneath it. */
export function RemotePickerHost() {
  const [, setVersion] = useState(0);
  useEffect(() => subscribeRemotePicker(() => setVersion(value => value + 1)), []);
  const picker = remotePicker();
  const state = picker?.state();
  return picker && state ? <Picker picker={picker} state={state} /> : null;
}

function Picker({ picker, state }: { picker: RemotePicker; state: PickerState }) {
  const { view } = state;
  const root = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<Layer | null>(null);
  const layerRef = useRef(layer);
  layerRef.current = layer;
  /** The control focus goes back to: the last one that had it, and the one a layer opened from. */
  const last = useRef<string | undefined>(undefined);
  const opener = useRef<string | undefined>(undefined);
  /** Counts presses on the last screen that is on. Each one points at Stop. */
  const [refusals, setRefusals] = useState(0);
  const [pointed, setPointed] = useState(false);
  const [title, setTitle] = useState<PickerTitle>({ heading: "" });

  const contentId = view.source.content_id;
  useEffect(() => {
    let alive = true;
    setTitle({ heading: "" });
    if (contentId) picker.title(contentId).then(next => { if (alive) setTitle(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [picker, contentId]);

  useEffect(() => {
    if (!refusals) return;
    setPointed(true);
    root.current?.querySelector('[data-picker-key="stop"]')?.scrollIntoView({ block: "nearest" });
    const timer = window.setTimeout(() => setPointed(false), POINT_MS);
    return () => window.clearTimeout(timer);
  }, [refusals]);

  const byKey = (key: string | undefined) => key
    ? Array.from(root.current?.querySelectorAll<HTMLElement>("[data-picker-key]") ?? []).find(element => element.dataset.pickerKey === key)
    : undefined;

  /** Where focus starts: the screen a viewer most likely came to add, else the first. */
  const first = () => root.current?.querySelector<HTMLElement>("[data-picker-first]") ?? root.current?.querySelector<HTMLElement>("[data-tv-focusable='true']");

  // Focus is the picker's while it is open: a page or a player that mounts underneath may take it.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    /** What a page underneath last tried to focus: where focus goes if `before` has gone. */
    let under: HTMLElement | null = null;
    const onFocus = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (root.current?.contains(target)) {
        last.current = target.closest<HTMLElement>("[data-picker-key]")?.dataset.pickerKey;
        return;
      }
      if (askedOverPicker(target)) return;
      under = target;
      if (!questionUp()) (byKey(last.current) ?? first())?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("focusin", onFocus);
      requestAnimationFrame(() => afterQuestions(() => {
        const back = before?.isConnected && before !== document.body ? before : under?.isConnected ? under : null;
        if (back) back.focus({ preventScroll: true });
        // The player that was here has gone: the page's own first control.
        else attemptFirstContentFocus(30);
      }));
    };
  }, []);

  // A layer that opens takes focus; one that closes gives it back.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // A dialog about a screen that has gone closes by itself, even under a question.
      if (questionUp()) return;
      (layer ? first() : byKey(opener.current) ?? first())?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [layer?.kind]);

  // A row that went away (a group removed, a screen gone) leaves focus nowhere.
  useEffect(() => {
    if (root.current && !root.current.contains(document.activeElement) && !questionUp()) (byKey(last.current) ?? first())?.focus({ preventScroll: true });
  });

  // A question that goes can leave focus nowhere (its own place to go back to was a row that has
  // gone), with nothing to redraw the picker.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (document.activeElement === document.body && !questionUp()) (byKey(last.current) ?? first())?.focus({ preventScroll: true });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLInputElement;
      if (!isBack(event) && !(event.key === "Backspace" && !typing)) return;
      if (askedOverPicker(document.activeElement)) return;
      event.stopImmediatePropagation();
      // The TV's keyboard takes Back first.
      if (typing && virtualKeyboardVisible()) return;
      event.preventDefault();
      if (event.repeat) return;
      if (layerRef.current) setLayer(null);
      else picker.close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [picker]);

  const open = (next: Layer, from: string) => {
    opener.current = from;
    setLayer(next);
  };
  // A dialog about a screen or group that has gone is over.
  const gone = layer !== null && (
    layer.kind === "room" ? !view.rooms.some(room => room.device.id === layer.id)
      : layer.kind === "group" ? !view.saved.some(saved => saved.group.id === layer.id)
      : layer.groupId !== undefined && !view.groupIds.includes(layer.groupId));
  useEffect(() => { if (gone) setLayer(null); }, [gone]);

  const on = roomsOn(view);
  const target = (view.rooms.find(room => room.status === "off") ?? view.rooms[0])?.device.id;

  let content: ReactNode;
  if (layer?.kind === "room") {
    const room = view.rooms.find(entry => entry.device.id === layer.id);
    content = room ? (
      <Dialog title={roomLabel(room)}>
        <Row pickerKey="only" first onClick={() => { picker.only(room.device.id); setLayer(null); }}>{onlyText(view, room)}</Row>
        {view.canGroup ? (
          <Row pickerKey="turn" onClick={() => { picker.turn(room.device.id); setLayer(null); }}>{on.includes(room.device.id) ? "Remove" : "Add"}</Row>
        ) : null}
      </Dialog>
    ) : null;
  } else if (layer?.kind === "group") {
    const saved = view.saved.find(entry => entry.group.id === layer.id)?.group;
    content = saved ? (
      <Dialog title={saved.name}>
        <Row pickerKey="edit" first onClick={() => setLayer({ kind: "editor", groupId: saved.id, name: saved.name, rooms: saved.device_ids })}>Save group</Row>
        <Row pickerKey="remove" className="destructive" onClick={() => { picker.deleteGroup(saved.id); setLayer(null); }}>Remove</Row>
        <Row pickerKey="cancel" onClick={() => setLayer(null)}>Cancel</Row>
      </Dialog>
    ) : null;
  } else if (layer && !gone) {
    content = <Editor view={view} editor={layer} onChange={setLayer} onSave={(name, ids) => {
      picker.saveGroup(name, ids, layer.groupId);
      setLayer(null);
    }} />;
  }

  return (
    <div ref={root} className="remote-picker" data-modal="true">
      {content ?? (
        <div className="remote-picker-panel" role="dialog" aria-label="Devices">
          <Header picker={picker} state={state} title={title} />
          <div className="remote-picker-list">
            {view.everywhere !== null ? (
              <RoomRow pickerKey="all" name="Play on all TVs" on={view.everywhere} onClick={() => picker.everywhere(!view.everywhere)} />
            ) : null}
            {view.saved.length ? (
              <div className="remote-picker-saved" data-picker-row>
                {view.saved.map(saved => (
                  <Row key={saved.group.id} pickerKey={`group:${saved.group.id}`} className="remote-picker-chip" pressed={saved.on}
                    onHold={() => open({ kind: "group", id: saved.group.id }, `group:${saved.group.id}`)} onClick={() => picker.playGroup(saved.group)}>
                    {saved.on ? <Check /> : null}<span>{saved.group.name}</span>
                  </Row>
                ))}
              </div>
            ) : null}
            {view.rooms.map(room => {
              const elsewhere = room.status === "elsewhere";
              const checked = room.status === "playing" || room.status === "joining";
              // Nothing to offer on another title's screen, or on the only one that is on.
              const holds = !elsewhere && !(checked && on.length === 1);
              return (
                <RoomRow key={room.device.id} pickerKey={`room:${room.device.id}`} first={room.device.id === target}
                  name={roomLabel(room)} status={roomStatus(room, view, state.paused)}
                  on={elsewhere ? null : checked} joining={room.status === "joining"} failed={Boolean(room.failure)}
                  onHold={holds ? () => open({ kind: "room", id: room.device.id }, `room:${room.device.id}`) : undefined}
                  onClick={() => { if (!picker.turn(room.device.id)) setRefusals(count => count + 1); }} />
              );
            })}
            <div className="remote-picker-actions" data-picker-row>
              {view.canGroup && view.rooms.length > 1 ? (
                <Row pickerKey="save" className="remote-picker-chip" onClick={() => open({ kind: "editor", name: "", rooms: on }, "save")}>Save group</Row>
              ) : null}
              <Row pickerKey="stop" className={`remote-picker-chip${pointed ? " is-pointed" : ""}`} onClick={() => { picker.stopEverywhere(); picker.close(); }}>
                {on.length > 1 ? "Stop everywhere" : "Stop Playback"}
              </Row>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Header({ picker, state, title }: { picker: RemotePicker; state: PickerState; title: PickerTitle }) {
  const duration = picker.duration();
  return (
    <div className="remote-picker-header">
      <h2>{title.heading}</h2>
      {title.line ? <p>{title.line}</p> : null}
      {duration !== null ? <Progress picker={picker} duration={duration} /> : null}
      <div className="remote-picker-transport" data-picker-row>
        <button type="button" data-tv-focusable="true" data-picker-key="back" className="remote-picker-button" aria-label={`Skip back ${state.skip.back} seconds`}
          onClick={() => picker.jump(-state.skip.back)}><TransportGlyph name="back10" seconds={state.skip.back} /></button>
        <button type="button" data-tv-focusable="true" data-picker-key="play" className="remote-picker-button" aria-label={state.paused ? "Play" : "Pause"}
          onClick={() => picker.toggle()}><TransportGlyph name={state.paused ? "play" : "pause"} /></button>
        <button type="button" data-tv-focusable="true" data-picker-key="forward" className="remote-picker-button" aria-label={`Skip forward ${state.skip.forward} seconds`}
          onClick={() => picker.jump(state.skip.forward)}><TransportGlyph name="forward30" seconds={state.skip.forward} /></button>
      </div>
      {state.failure ? <p className="remote-picker-failure" role="status">{state.failure}</p> : null}
    </div>
  );
}

/** Where the title is, a few times a second. Nothing else is redrawn for it. */
function Progress({ picker, duration }: { picker: RemotePicker; duration: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(value => value + 1), 250);
    return () => window.clearInterval(timer);
  }, []);
  const position = Math.min(duration, Math.max(0, picker.position()));
  return (
    <div className="remote-picker-progress">
      <div><span style={{ transform: `scaleX(${position / duration})` }} /></div>
      <p><span>{formatClock(position)}</span><span>-{formatClock(duration - position)}</span></p>
    </div>
  );
}

/**
 * A control that OK presses. With `onHold`, holding OK (or the pointer's button) opens its menu
 * instead: spatial navigation times the key (`data-menu-context`), and this times the pointer.
 */
function Row({ pickerKey, className, first, pressed, onClick, onHold, disabled, children }: {
  pickerKey: string;
  className?: string;
  first?: boolean;
  pressed?: boolean;
  onClick: () => void;
  onHold?: () => void;
  /** Keeps its place for focus, and does nothing. */
  disabled?: boolean;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const hold = useRef(onHold);
  hold.current = onHold;
  const timer = useRef<number | undefined>(undefined);
  /** The pointer's hold opened the menu, so the click that follows its release is not a press. */
  const held = useRef(false);
  useEffect(() => {
    const element = button.current!;
    const openMenu = () => hold.current?.();
    element.addEventListener("silo:open-card-menu", openMenu);
    return () => {
      element.removeEventListener("silo:open-card-menu", openMenu);
      window.clearTimeout(timer.current);
    };
  }, []);
  const let_go = () => window.clearTimeout(timer.current);
  return (
    <button ref={button} type="button" data-tv-focusable="true" data-picker-key={pickerKey} data-picker-first={first ? "" : undefined}
      data-menu-context={onHold ? "true" : undefined} aria-pressed={pressed} aria-disabled={disabled || undefined}
      className={className ?? "remote-picker-row"}
      onPointerDown={() => {
        held.current = false;
        if (hold.current) timer.current = window.setTimeout(() => { held.current = true; hold.current?.(); }, HOLD_MS);
      }}
      onPointerUp={let_go} onPointerLeave={let_go}
      onClick={() => { if (held.current) held.current = false; else if (!disabled) onClick(); }}>
      {children}
    </button>
  );
}

function RoomRow({ pickerKey, name, status, on, joining, failed, first, onClick, onHold }: {
  pickerKey: string;
  name: string;
  status?: string;
  /** Null for a screen that plays another title. */
  on: boolean | null;
  joining?: boolean;
  failed?: boolean;
  first?: boolean;
  onClick: () => void;
  onHold?: () => void;
}) {
  return (
    <Row pickerKey={pickerKey} first={first} pressed={on ?? undefined} onClick={onClick} onHold={onHold}>
      <span className="remote-picker-name">
        <strong>{name}</strong>
        {status ? <small className={failed ? "is-failed" : undefined} aria-live="polite">{status}</small> : null}
      </span>
      {on === null ? null : (
        <span className={`remote-picker-check${on ? " is-on" : ""}`} aria-hidden="true">
          {joining ? <i /> : null}
          <b>{on ? <Check /> : null}</b>
        </span>
      )}
    </Row>
  );
}

function Check() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className="remote-picker-tick"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function Dialog({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="remote-picker-panel remote-picker-dialog" role="dialog" aria-label={title}>
      <div className="remote-picker-list">
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Save group, as tvOS has it: a name and the screens, for a new group or a saved one. */
function Editor({ view, editor, onChange, onSave }: {
  view: RoomsView;
  editor: Extract<Layer, { kind: "editor" }>;
  onChange: (next: Layer) => void;
  onSave: (name: string, deviceIds: string[]) => void;
}) {
  const name = editor.name.trim();
  // A saved group keeps its screens that are asleep, which have no row to switch off. The server
  // counts them in the group's size.
  const chosen = editor.rooms.filter(id => editor.groupId !== undefined || view.rooms.some(room => room.device.id === id));
  const ready = name.length > 0 && chosen.length >= 2 && chosen.length <= MAX_GROUP_SCREENS;
  return (
    <div className="remote-picker-panel remote-picker-dialog" role="dialog" aria-label="Save group">
      <div className="remote-picker-list">
        <input className="remote-picker-input" data-tv-focusable="true" data-picker-key="name" data-picker-first="" aria-label="Group name"
          placeholder="Group name" maxLength={MAX_GROUP_NAME} value={editor.name} onChange={event => onChange({ ...editor, name: event.target.value })} />
        {view.rooms.map(room => {
          const checked = editor.rooms.includes(room.device.id);
          return <RoomRow key={room.device.id} pickerKey={`pick:${room.device.id}`} name={roomLabel(room)} on={checked}
            onClick={() => onChange({ ...editor, rooms: checked ? editor.rooms.filter(id => id !== room.device.id) : [...editor.rooms, room.device.id] })} />;
        })}
        <div className="remote-picker-actions" data-picker-row>
          <Row pickerKey="confirm" className="remote-picker-chip" disabled={!ready} onClick={() => onSave(name, chosen)}>Save group</Row>
        </div>
      </div>
    </div>
  );
}

const roomName = (room: Room) => room.here ? "This device" : room.device.name;
/** The name with what tells two screens of the same name apart. */
const roomLabel = (room: Room) => [roomName(room), room.suffix].filter(Boolean).join(" · ");

/** The quiet line under a screen's name (Android's `Room.statusText`). */
function roomStatus(room: Room, view: RoomsView, paused: boolean): string | undefined {
  if (room.failure) return pickerFailureText(room.failure.reason, room.failure.leaving ? [] : [roomName(room)]);
  if (room.status === "joining") return view.moving ? "Moving playback…" : "Joining playback…";
  if (room.status === "elsewhere") return "Playing now";
  if (room.status !== "playing") return undefined;
  return paused ? "Paused" : "Playing now";
}

/** The word for playing on this screen and nowhere else. */
function onlyText(view: RoomsView, room: Room): string {
  const on = roomsOn(view);
  if (on.length > 1 || on.includes(room.device.id)) return "Only here";
  return room.here ? "Play here" : "Move";
}
