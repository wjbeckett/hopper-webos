// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/errors";
import { deleteProfile, getEditableProfileList, updateProfile, verifyProfilePin, type EditableProfile } from "../api/silo";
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
  const showEditor = async () => {
    await act(async () => root.render(createElement(ProfileEditorScreen, {
      session, run: <T,>(call: (manager: { profileId: string }) => Promise<T>) => call({ profileId: "1" }),
      profileId: "2", onDone: () => undefined, onCancel: () => undefined
    })));
    await frames();
  };
  const list = (stored: EditableProfile) => ({ profiles: [stored], requestsAllowedSupported: true, farmAvatarsSupported: false, advisoryAgeSupport: "limitAndRequire" as const });

  it("after no answer, keeps what was set elsewhere and what was changed here", async () => {
    vi.mocked(getEditableProfileList).mockResolvedValueOnce(list(profile()))
      .mockResolvedValue(list(profile({ name: "Samuel", maxContentRating: "PG", maxAdvisoryAge: 9, maxPlaybackQuality: "1080p", hasPin: true })));
    vi.mocked(updateProfile).mockRejectedValueOnce(new NetworkError()).mockResolvedValue();
    await showEditor();
    await press("4K");
    await press("✓ Save Changes");
    await press("✓ Save Changes");
    expect(vi.mocked(updateProfile).mock.calls[1][3]).toEqual({ name: "Samuel", is_child: false, max_playback_quality: "2160p" });
  });

  it("puts focus back on Save when the save fails", async () => {
    vi.mocked(getEditableProfileList).mockResolvedValue(list(profile()));
    vi.mocked(updateProfile).mockImplementation(async () => { (document.activeElement as HTMLElement | null)?.blur(); throw stale(); });
    await showEditor();
    await press("✓ Save Changes");
    expect(document.activeElement).toBe(find("✓ Save Changes"));
  });
});
