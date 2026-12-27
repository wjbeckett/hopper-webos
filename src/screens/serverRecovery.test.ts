// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { checkSavedServer } from "../api/serverCheck";
import { serverRegistry } from "../core/serverRegistry";
import type { Session } from "../types";

vi.mock("../api/serverCheck", async original => ({ ...await original<typeof import("../api/serverCheck")>(), checkSavedServer: vi.fn() }));
vi.mock("./ServerSetupScreen", () => ({
  ServerSetupScreen: ({ onContinue }: { onContinue: (url: string) => void }) => createElement("div", null,
    createElement("button", { onClick: () => onContinue(SERVER) }, "Choose saved"),
    createElement("button", { onClick: () => { serverRegistry.remove(serverRegistry.active()!.id); onContinue(SERVER); } }, "Remove and add again"))
}));
vi.mock("./FirstRunSetupScreen", () => ({ FirstRunSetupScreen: () => createElement("h1", null, "First-run setup") }));
vi.mock("./DeviceLoginScreen", () => ({ DeviceLoginScreen: () => createElement("h1", null, "Code sign-in") }));
vi.mock("./HomeScreen", () => ({ HomeScreen: () => createElement("h1", null, "Home") }));
let pinForgotten = () => undefined as void;
vi.mock("../core/pinPrompt", async original => ({
  ...await original<typeof import("../core/pinPrompt")>(),
  onPinForgotten: (listener: () => void) => { pinForgotten = listener; return () => undefined; }
}));

const SERVER = "https://silo.example.com";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const press = async (label: string) => {
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === label)!.click());
  await settle();
};
const heading = () => host.querySelector("h1")?.textContent;

beforeEach(async () => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  localStorage.clear();
  const entry = serverRegistry.upsert(SERVER);
  serverRegistry.saveSession({ serverUrl: entry.url, userId: "u", username: "will", accessToken: "a", refreshToken: "r" } as Session);
  vi.mocked(checkSavedServer).mockResolvedValue("needs-setup");
  root = createRoot(host = document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(App)); });
  await settle();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the page about a saved server that can't be used (#598)", () => {
  it("leads to first-run setup when Manage servers chooses a server that needs it", async () => {
    await press("Manage servers");
    await press("Choose saved");
    expect(heading()).toBe("First-run setup");
  });

  it("does not strand the app when the server is removed and added again", async () => {
    await press("Manage servers");
    vi.mocked(checkSavedServer).mockResolvedValue("sign-in");
    await press("Remove and add again");
    expect(heading()).toBe("Code sign-in");
  });

  it("gives way to the sign-in that removes a forgotten children's PIN", async () => {
    expect(heading()).toBe("This server isn't ready");
    await act(async () => pinForgotten());
    await settle();
    expect(heading()).toBe("Code sign-in");
  });
});
