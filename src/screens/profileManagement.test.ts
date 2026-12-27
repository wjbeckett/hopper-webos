// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/errors";
import { deleteProfile, getEditableProfileList, requestAsManager, updateProfile, verifyProfilePin, type EditableProfile } from "../api/silo";
import { installSpatialNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { ProfileEditorScreen } from "./ProfileEditorScreen";
import { ProfileSelectionScreen } from "./ProfileSelectionScreen";

vi.mock("../api/silo", () => ({
  getHouseholdProfiles: async () => [{ id: "1", name: "Parent", hasPin: true, isPrimary: true }, { id: "2", name: "Sam", hasPin: false }],
  getEditableProfileList: vi.fn(), getAssignableLibraries: async () => [], getAvatarCatalog: async () => [],
  verifyProfilePin: vi.fn(), deleteProfile: vi.fn(), updateProfile: vi.fn(), createProfile: vi.fn(),
  profileErrorMessage: (cause: Error) => cause.message, requestAsManager: vi.fn(), serverImageUrl: () => ""
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const session = { serverUrl: "https://silo.example.com", userId: "u", username: "will" } as Session;
const stale = () => new ApiError({ status: 403, path: "/profiles", code: "profile_verification_required" });
const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
const find = (label: string, within: Element = host) => [...within.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent ?? "").trim() === label)!;
const press = async (label: string, within?: Element) => { await act(async () => find(label, within).click()); await frames(); };
const prompt = () => host.querySelector(".household-pin");
const enterPin = async () => { for (const digit of "1234") await press(digit, prompt() ?? host); };
const profile = (over: Partial<EditableProfile> = {}): EditableProfile => ({
  id: "2", name: "Sam", hasPin: false, isPrimary: false, isChild: false, maxContentRating: null, maxAdvisoryAge: null,
  requireAdvisoryAge: false, maxPlaybackQuality: null, qualityPreference: null, subtitleMode: null,
  libraryRestrictionsEnabled: false, allowedLibraryIds: [], requestsAllowed: true, ...over
});

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  // jsdom lays nothing out, and focus on entry skips what has no offsetParent.
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentElement; } });
  vi.mocked(verifyProfilePin).mockReset().mockResolvedValue("token");
  vi.mocked(deleteProfile).mockReset().mockRejectedValue(stale());
  vi.mocked(updateProfile).mockReset();
  vi.mocked(getEditableProfileList).mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function openManage() {
  await press("Manage");
  await enterPin();
}
async function askAgain() {
  await press("Delete Sam");
  await press("Delete profileThis cannot be undone.");
  expect(prompt()).not.toBeNull();
}
async function showPicker() {
  await act(async () => root.render(createElement(ProfileSelectionScreen, {
    session, onSelect: () => undefined, onChangeAccount: () => undefined, onSignOut: () => undefined, onLeaveChild: (_: string, action: () => void) => action()
  })));
  await frames();
}

describe("the PIN asked again while managing profiles (#597)", () => {
  it("ends the Manage session on Cancel, with focus on the page", async () => {
    await showPicker();
    await openManage();
    await askAgain();
    await press("Cancel", prompt()!);
    expect(prompt()).toBeNull();
    expect(find("Manage")).toBeDefined();
    expect(find("Delete Sam")).toBeUndefined();
    expect(host.contains(document.activeElement)).toBe(true);
    expect(deleteProfile).toHaveBeenCalledTimes(1);
  });

  it("drops a PIN accepted after Cancel, and leaves a later question up", async () => {
    await showPicker();
    await openManage();
    await askAgain();
    let late!: (token: string) => void;
    vi.mocked(verifyProfilePin).mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
    await enterPin();
    await press("Cancel", prompt()!);
    await act(async () => late("late"));
    await frames();
    expect(find("Delete Sam")).toBeUndefined();

    // The same, with a second question open when the first check answers.
    await openManage();
    await askAgain();
    vi.mocked(verifyProfilePin).mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
    await enterPin();
    await press("Cancel", prompt()!);
    await openManage();
    await askAgain();
    await act(async () => late("late"));
    await frames();
    expect(prompt()).not.toBeNull();
    await press("Cancel", prompt()!);
    expect(find("Done")).toBeUndefined();
  });
});

describe("saving a profile (#597)", () => {
  const showEditor = async (onDone: () => void = () => undefined) => {
    await act(async () => root.render(createElement(ProfileEditorScreen, {
      session, run: <T,>(call: (manager: { profileId: string }) => Promise<T>) => call({ profileId: "1" }),
      profileId: "2", onDone, onCancel: () => undefined
    })));
    await frames();
  };
  const list = (stored: EditableProfile) => ({ profiles: [stored], requestsAllowedSupported: true, farmAvatarsSupported: false, advisoryAgeSupport: "limitAndRequire" as const });

  const patch = (call: number) => vi.mocked(updateProfile).mock.calls[call][3];
  const save = () => press("✓ Save Changes");

  it("sends a value changed back after a save the server applied without answering", async () => {
    vi.mocked(getEditableProfileList).mockResolvedValueOnce(list(profile({ maxPlaybackQuality: "1080p" })))
      .mockResolvedValue(list(profile({ maxPlaybackQuality: "2160p" })));
    vi.mocked(updateProfile).mockRejectedValueOnce(new NetworkError()).mockResolvedValue();
    await showEditor();
    await press("4K");
    await save();
    expect(find("4K").getAttribute("aria-pressed")).toBe("true");
    await press("1080p");
    await save();
    expect(patch(1)).toEqual({ name: "Sam", is_child: false, max_playback_quality: "1080p" });
  });

  it("after no answer, shows and leaves alone what was set elsewhere", async () => {
    vi.mocked(getEditableProfileList).mockResolvedValueOnce(list(profile()))
      .mockResolvedValue(list(profile({ name: "Samuel", maxAdvisoryAge: 9, maxPlaybackQuality: "1080p", hasPin: true })));
    vi.mocked(updateProfile).mockRejectedValueOnce(new NetworkError()).mockResolvedValue();
    await showEditor();
    await save();
    expect(find("1080p").getAttribute("aria-pressed")).toBe("true");
    await save();
    expect(patch(1)).toEqual({ name: "Samuel", is_child: false });
  });

  it("saves nothing until the profile has been read again", async () => {
    vi.mocked(getEditableProfileList).mockResolvedValueOnce(list(profile()))
      .mockRejectedValueOnce(new NetworkError()).mockResolvedValue(list(profile({ maxPlaybackQuality: "2160p" })));
    vi.mocked(updateProfile).mockRejectedValueOnce(new NetworkError()).mockResolvedValue();
    await showEditor();
    await press("4K");
    await save();
    expect(host.textContent).toContain("couldn't be read again");
    await save();
    expect(updateProfile).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("what is saved now");
    await save();
    expect(updateProfile).toHaveBeenCalledTimes(2);
  });

  it("visits every row Up and Down, to the libraries, Allow requests and Save", async () => {
    const uninstall = installSpatialNavigation();
    vi.mocked(getEditableProfileList).mockResolvedValue(list(profile()));
    await showEditor();
    const arrow = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    const text = () => document.activeElement?.textContent ?? "";
    const rows = ["Child Profile", "Maximum advisory age", "No limit", "All libraries", "Allow requests", "✓ Save Changes"];
    await act(async () => [...host.querySelectorAll<HTMLElement>(".profile-form > .profile-form-switch")][0].focus());
    for (const row of rows.slice(1)) {
      await arrow("ArrowDown");
      // The rating ladder is entered on its selected choice.
      if (row === "Maximum advisory age" && text() === "Any") await arrow("ArrowDown");
      expect(text()).toContain(row);
    }
    for (const row of [...rows].reverse().slice(1)) {
      await arrow("ArrowUp");
      if (row === "Child Profile" && text() === "Any") await arrow("ArrowUp");
      expect(text()).toContain(row);
    }
    uninstall();
  });

  it("names the stored profile on Allowed titles, not a typed rename, and ignores a late save", async () => {
    const done = vi.fn();
    let answer!: () => void;
    vi.mocked(getEditableProfileList).mockResolvedValue(list(profile({ maxContentRating: "PG" })));
    vi.mocked(requestAsManager).mockImplementation(async (_session, _manager, path) => (path.startsWith("/capabilities") ? { state: "available" } : { items: [] }) as never);
    vi.mocked(updateProfile).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    await showEditor(done);
    const input = host.querySelector<HTMLInputElement>('[aria-label="Profile name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Parent Two");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Allowed titlesTitles it can watch above its saved limit›");
    expect(host.textContent).toContain("Titles Sam can watch");
    await press("‹ Done");
    await save();
    await act(async () => root.render(null));
    await act(async () => answer());
    expect(done).not.toHaveBeenCalled();
  });

  it("puts focus back on Save when the save fails", async () => {
    vi.mocked(getEditableProfileList).mockResolvedValue(list(profile()));
    vi.mocked(updateProfile).mockImplementation(async () => { (document.activeElement as HTMLElement | null)?.blur(); throw stale(); });
    await showEditor();
    await press("✓ Save Changes");
    expect(document.activeElement).toBe(find("✓ Save Changes"));
  });
});
