// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serverRegistry } from "../core/serverRegistry";
import { installSpatialNavigation } from "../navigation/spatial";
import type { Session, SiloProfile } from "../types";
import { ProfileSelectionScreen } from "./ProfileSelectionScreen";

let answer: (profiles: SiloProfile[]) => void;
vi.mock("../api/silo", () => ({
  getHouseholdProfiles: () => new Promise(resolve => { answer = resolve; }),
  deleteProfile: vi.fn(), verifyProfilePin: vi.fn(), profileErrorMessage: () => "", serverImageUrl: () => ""
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
const button = (label: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent ?? "").trim() === label)!;
const press = async (key: string) => { await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); }); await frames(); };

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  // jsdom lays nothing out, and focus on entry skips what has no offsetParent.
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentElement; } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the profile picker after the active profile is deleted (#636)", () => {
  /** The session as it is then: no profile, and still carrying the deleted one's name. */
  const session = { serverUrl: "http://silo.test", accessToken: "a", refreshToken: "r", userId: "u", username: "Kid" } as Session;

  async function show() {
    serverRegistry.saveSession({ ...session, username: "will" }, { fromSignIn: true });
    serverRegistry.saveSession(session);
    await act(async () => root.render(createElement(ProfileSelectionScreen, {
      session, onSelect: () => undefined, onChangeAccount: () => undefined, onSignOut: () => undefined, onLeaveChild: (_: string, action: () => void) => action()
    })));
    // What the app does while the profiles are on their way: the only controls there take focus.
    await act(async () => button("Change account").focus());
  }
  const arrive = async () => { await act(async () => answer([{ id: "1", name: "Owner", hasPin: false, isPrimary: true, isChild: false }])); await frames(); };

  it("names the account and enters at the first profile", async () => {
    await show();
    await arrive();
    expect(host.textContent).toContain("Signed in as will");
    expect(document.activeElement).toBe(button("Owner"));
  });

  it("leaves focus on a button the viewer moved to while loading", async () => {
    await show();
    await press("ArrowRight");
    const moved = button("Sign out");
    await act(async () => moved.focus());
    await arrive();
    expect(document.activeElement).toBe(moved);
  });
});

describe("the last used profile (#550)", () => {
  /** Change Account closed this account's profile: the session carries it as the last used. */
  const session = { serverUrl: "http://silo.test", accessToken: "a", refreshToken: "r", userId: "u", username: "will", lastProfileId: "2" } as Session;
  const profiles: SiloProfile[] = [
    { id: "1", name: "Owner", hasPin: false, isPrimary: true, isChild: false },
    { id: "2", name: "Sam", hasPin: false, isPrimary: false, isChild: false },
    { id: "3", name: "Alex", hasPin: true, isPrimary: false, isChild: false }
  ];

  async function show(from: Session = session) {
    await act(async () => root.render(createElement(ProfileSelectionScreen, {
      session: from, onSelect: () => undefined, onChangeAccount: () => undefined, onSignOut: () => undefined, onLeaveChild: (_: string, action: () => void) => action()
    })));
    await act(async () => answer(profiles));
    await frames();
  }

  it("is marked and has focus", async () => {
    await show();
    expect(document.activeElement).toBe(button("Sam, last used"));
    expect(button("Sam, last used").textContent).toContain("Last used");
    expect(host.querySelectorAll(".profile-last-used")).toHaveLength(1);
  });

  it("is the open profile when the picker opens from it", async () => {
    await show({ ...session, profileId: "1" });
    expect(document.activeElement).toBe(button("Owner, last used"));
  });

  it("gives way to the profile whose PIN pad was left", async () => {
    await show();
    await act(async () => button("Alex, PIN protected").click());
    await frames();
    await act(async () => button("‹ Profiles").click());
    await frames();
    expect(document.activeElement).toBe(button("Alex, PIN protected"));
  });
});

describe("Left and Right in the profile form (#636)", () => {
  /** The form's limits, laid out as on screen: each control's left edge, top and width. */
  function form() {
    host.innerHTML = `<main class="content-screen"><div class="profile-form-body"><div class="profile-form">
      <section class="profile-form-panel">
        <div class="profile-form-ladder"><button data-tv-focusable="true" data-at="0,0,200">No limit</button><button data-tv-focusable="true" data-at="200,0,200">1080p</button></div>
        <div class="profile-form-ladder"><button data-tv-focusable="true" data-at="0,100,300">All libraries</button><button data-tv-focusable="true" data-at="300,100,300">Choose libraries</button></div>
        <div class="profile-form-libraries"><button class="browse-panel-row" data-tv-focusable="true" data-at="0,160,600">Films</button></div>
      </section>
      <button class="tv-button profile-form-submit" data-tv-focusable="true" data-at="0,300,200">Save</button>
    </div></div></main>`;
    host.querySelectorAll<HTMLElement>("[data-at]").forEach(element => {
      const [left, top, width] = element.dataset.at!.split(",").map(Number);
      element.getBoundingClientRect = () => ({ left, top, width, height: 50, right: left + width, bottom: top + 50, x: left, y: top }) as DOMRect;
    });
  }

  let uninstall: () => void;
  beforeEach(() => { uninstall = installSpatialNavigation(); form(); });
  afterEach(() => uninstall());

  it.each([
    ["Choose libraries", "ArrowLeft", "All libraries"],
    ["All libraries", "ArrowRight", "Choose libraries"],
    ["All libraries", "ArrowLeft", "All libraries"],
    ["No limit", "ArrowLeft", "No limit"],
    ["1080p", "ArrowRight", "1080p"],
    ["Films", "ArrowLeft", "Films"],
    ["Films", "ArrowRight", "Films"],
    ["Save", "ArrowRight", "Save"]
  ])("from %s, %s goes to %s", async (from, key, to) => {
    button(from).focus();
    await press(key);
    expect(document.activeElement).toBe(button(to));
  });
});

describe("the PIN's Remove in the profile form (#636)", () => {
  let uninstall: () => void;
  beforeEach(() => {
    uninstall = installSpatialNavigation();
    // The form with and without the avatar picker above the name.
    host.innerHTML = `<main class="content-screen"><div class="profile-form-body"><div class="profile-form">
      <section class="profile-form-section"><button data-tv-focusable="true">Cow</button></section>
      <section class="profile-form-section"><input class="profile-form-input" data-tv-focusable="true" aria-label="Profile name"></section>
      <section class="profile-form-section"><div class="profile-form-section-head"><button data-tv-focusable="true">Remove</button></div>
        <input class="profile-form-input" type="password" data-tv-focusable="true" aria-label="PIN"></section>
      <button class="profile-form-switch" data-tv-focusable="true">Child Profile</button>
    </div></div></main>`;
  });
  afterEach(() => uninstall());
  const control = (label: string) => host.querySelector<HTMLElement>(`input[aria-label='${label}']`) ?? button(label);

  it.each([
    ["Profile name", "ArrowDown", "Remove"],
    ["Remove", "ArrowDown", "PIN"],
    ["PIN", "ArrowUp", "Remove"],
    ["Remove", "ArrowUp", "Profile name"]
  ])("from %s, %s goes to %s", async (from, key, to) => {
    control(from).focus();
    await press(key);
    expect(document.activeElement).toBe(control(to));
  });
});
