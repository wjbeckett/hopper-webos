// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteDevice, RemoteSnapshot } from "../api/remotePlayback";
import { createRemotePicker, registerRemotePicker, type RemotePicker } from "../core/remotePicker";
import { installPointerNavigation } from "../navigation/pointer";
import { RemotePickerHost } from "./RemotePicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const idle = (id: string, name = id): RemoteDevice => ({ id, name, platform: "roku", leader: false, position: 0, paused: false });
const snapshot: RemoteSnapshot = {
  self_id: "tv", revision: 1, server_ms: 0, groups: [], commands: [], operations: [],
  devices: [{ ...idle("tv"), session_id: "s-tv", content_id: "m1", file_id: "7" }, idle("den-1111", "Den"), idle("den-2222", "Den")]
};

let root: Root;
let host: HTMLElement;
let picker: RemotePicker;
const cleanups: Array<() => void> = [];

const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
const key = (name: string) => document.querySelector<HTMLElement>(`[data-picker-key='${name}']`)!;

/** A question another part of the app asks, drawn before the picker as App's dialogs are. */
function question() {
  const dialog = document.createElement("div");
  dialog.setAttribute("data-modal", "true");
  dialog.innerHTML = "<button data-tv-focusable='true'>Allow</button><button data-tv-focusable='true'>Don't allow</button>";
  document.body.prepend(dialog);
  cleanups.push(() => dialog.remove());
  return Array.from(dialog.querySelectorAll("button"));
}

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  picker = createRemotePicker({
    roster: () => ({ snapshot, observedAtMs: 0 }),
    support: () => ({ devices: true, move: true, group: true, launch: false, sampleTime: true }),
    operate: () => new Promise(() => undefined),
    receive: () => undefined, refresh: () => undefined, disabled: () => undefined, notice: () => undefined,
    title: async () => ({ heading: "A Film" }),
    now: () => 0
  });
  cleanups.push(registerRemotePicker(picker));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(RemotePickerHost)); });
  await act(async () => { picker.open("s-tv", { back: 10, forward: 30 }); });
  await frames();
});

afterEach(async () => {
  picker.reset();
  await act(async () => root.unmount());
  cleanups.splice(0).forEach(cleanup => cleanup());
  host.remove();
  vi.restoreAllMocks();
});

describe("a question over the Devices picker (#526)", () => {
  it("keeps focus while the picker redraws", async () => {
    const [, refuse] = question();
    refuse.focus();
    await act(async () => { picker.observe(snapshot); });
    await frames();
    expect(document.activeElement).toBe(refuse);
  });

  it("is what the pointer points at", async () => {
    cleanups.push(installPointerNavigation());
    const [allow, refuse] = question();
    allow.focus();
    let x = 0;
    const point = (element: Element) => element.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: ++x, clientY: 1 }));
    point(refuse);
    expect(document.activeElement).toBe(refuse);
    point(key("stop"));
    expect(document.activeElement).toBe(refuse);
  });
});

describe("screens with one name (#526)", () => {
  it("are told apart in the group editor", async () => {
    await act(async () => { key("save").click(); });
    expect(key("pick:den-1111").textContent).toContain("Den · 1111");
    expect(key("pick:den-2222").textContent).toContain("Den · 2222");
  });
});
