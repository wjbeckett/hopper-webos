// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteDevice, RemoteSnapshot } from "../api/remotePlayback";
import { createRemotePicker, registerRemotePicker, type RemotePicker } from "../core/remotePicker";
import { ANSWER_GRACE_MS, PhoneApproval } from "./PhoneApproval";
import { RemotePickerHost } from "./RemotePicker";

const hub = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let waiting: Array<{ id: string; deviceName: string }> = [];
  const answered: string[] = [];
  return {
    answered,
    ask(id: string) { waiting = [{ id, deviceName: "Phone" }]; listeners.forEach(listener => listener()); },
    phoneRequests: () => waiting,
    subscribePhoneRequests: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    answerPhoneRequest(_id: string, answer: string) { answered.push(answer); waiting = []; listeners.forEach(listener => listener()); }
  };
});
vi.mock("../control/hub", () => hub);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const idle = (id: string): RemoteDevice => ({ id, name: id, platform: "roku", leader: false, position: 0, paused: false });
const self: RemoteDevice = { ...idle("tv"), session_id: "s-tv", content_id: "m1", file_id: "7" };

let root: Root;
let host: HTMLElement;
let page: HTMLButtonElement;
let picker: RemotePicker;
let snapshot: RemoteSnapshot;
let unregister: () => void;
let request = 0;

const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const key = (name: string) => document.querySelector<HTMLElement>(`[data-picker-key='${name}']`)!;
const answerButton = (answer: string) => document.querySelector<HTMLElement>(`[data-answer='${answer}']`)!;
const press = (name: string) => act(async () => {
  for (const type of ["keydown", "keyup"]) document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
});
const render = (where: string) => act(async () => {
  // As App has it: the player's page and the others hold the question at different places.
  root.render(createElement(Fragment, null, createElement(where, null, createElement(PhoneApproval)), createElement(RemotePickerHost)));
});
/** The clock the question's grace period reads. */
let now = 0;
const settle = () => { now += ANSWER_GRACE_MS; };
const ask = async () => {
  await act(async () => hub.ask(`r${++request}`));
  await press("ArrowRight");
  expect(document.activeElement).toBe(answerButton("refuse"));
  settle();
};
const openPicker = async () => {
  await act(async () => { picker.open("s-tv", { back: 10, forward: 30 }); });
  await frames();
};

beforeEach(async () => {
  hub.answered.length = 0;
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  snapshot = { self_id: "tv", revision: 1, server_ms: 0, groups: [], commands: [], operations: [], devices: [self, idle("den"), idle("hall")] };
  picker = createRemotePicker({
    roster: () => ({ snapshot, observedAtMs: 0 }),
    support: () => ({ devices: true, move: true, group: true, launch: false, sampleTime: true }),
    operate: () => new Promise(() => undefined),
    receive: () => undefined, refresh: () => undefined, disabled: () => undefined, notice: () => undefined,
    title: async () => ({ heading: "A Film" }),
    now: () => 0
  });
  unregister = registerRemotePicker(picker);
  page = document.body.appendChild(document.createElement("button"));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render("div");
  page.focus();
});

afterEach(async () => {
  await act(async () => hub.answerPhoneRequest("", "dismiss"));
  picker.reset();
  await act(async () => root.unmount());
  unregister();
  host.remove();
  page.remove();
  vi.restoreAllMocks();
});

describe("the allow-a-phone question keeps its place (#162)", () => {
  it("goes back to the button it was on when something takes focus", async () => {
    await ask();
    await act(async () => page.focus());
    expect(document.activeElement).toBe(answerButton("refuse"));
    await press("Enter");
    expect(hub.answered).toEqual(["refuse"]);
  });

  it("answers nothing on an OK that finds focus nowhere", async () => {
    await ask();
    (document.activeElement as HTMLElement).blur();
    await press("Enter");
    expect(hub.answered).toEqual([]);
    expect(document.activeElement).toBe(answerButton("refuse"));
  });

  it("keeps the button when it is mounted again, as when the player closes", async () => {
    await ask();
    await render("section");
    expect(document.activeElement).toBe(answerButton("refuse"));
  });
});

describe("a second phone's question (#637)", () => {
  it("does not start on Allow when it takes the first one's place", async () => {
    await ask();
    await act(async () => hub.ask(`r${++request}`));
    expect(document.activeElement).toBe(answerButton("refuse"));
    // Nor when the player closing then mounts it again.
    await render("section");
    expect(document.activeElement).toBe(answerButton("refuse"));
    settle();
    await press("Enter");
    expect(hub.answered).toEqual(["refuse"]);
  });

  it("starts on Allow once no phone had been waiting", async () => {
    await ask();
    await press("Enter");
    await act(async () => hub.ask(`r${++request}`));
    expect(document.activeElement).toBe(answerButton("allow"));
  });
});

describe("an OK or a click as the question appears (#637)", () => {
  const click = (answer: string) => act(async () => answerButton(answer).click());

  it("answers nothing on the first question, which still starts on Allow", async () => {
    await act(async () => hub.ask(`r${++request}`));
    expect(document.activeElement).toBe(answerButton("allow"));
    await press("Enter");
    await click("allow");
    now = ANSWER_GRACE_MS - 1;
    await press("Enter");
    expect(hub.answered).toEqual([]);
    now = ANSWER_GRACE_MS;
    await press("Enter");
    expect(hub.answered).toEqual(["allow"]);
  });

  it("does not let a click meant for the first phone allow the second", async () => {
    await ask();
    await act(async () => hub.ask(`r${++request}`));
    await click("allow");
    await click("allow");
    expect(hub.answered).toEqual([]);
    settle();
    await click("allow");
    expect(hub.answered).toEqual(["allow"]);
  });
});

describe("focus once the question closes (#637)", () => {
  it("goes to the screen's first control when there is no saved place to return to", async () => {
    Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentElement; } });
    const screen = document.body.appendChild(document.createElement("main"));
    screen.className = "content-screen";
    screen.innerHTML = "<button data-tv-focusable='true'>First</button>";
    page.blur();
    await ask();
    // The player closes under it: the dialog is mounted again.
    await render("section");
    await press("Enter");
    await frames();
    expect(document.activeElement).toBe(screen.firstElementChild);
    screen.remove();
    delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
  });
});

describe("the question over the Devices picker (#526)", () => {
  it("keeps focus when the picker closes, and goes back to the page once answered", async () => {
    await openPicker();
    await ask();
    await act(async () => picker.close());
    await frames();
    expect(document.activeElement).toBe(answerButton("refuse"));
    await press("Enter");
    await frames();
    expect(hub.answered).toEqual(["refuse"]);
    expect(document.activeElement).toBe(page);
  });

  it("gives the picker focus again when the row it came from has gone", async () => {
    await openPicker();
    await act(async () => key("room:den").focus());
    await ask();
    snapshot = { ...snapshot, revision: 2, devices: [self, idle("hall")] };
    await act(async () => picker.observe(snapshot));
    await frames();
    expect(document.activeElement).toBe(answerButton("refuse"));
    await press("Enter");
    await frames();
    expect(document.querySelector(".remote-picker")!.contains(document.activeElement)).toBe(true);
  });
});
