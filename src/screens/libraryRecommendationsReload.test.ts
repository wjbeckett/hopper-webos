// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeRail, Session, SiloLibrary } from "../types";
import { LibraryRecommendationsScreen } from "./LibraryRecommendationsScreen";

const getLibrariesRails = vi.fn<(...args: unknown[]) => Promise<HomeRail[]>>();
vi.mock("../api/silo", async original => ({
  ...await original<object>(),
  getLibrariesRails: (...args: unknown[]) => getLibrariesRails(...args)
}));
vi.mock("../components/FeaturedRailsScreen", () => ({ FeaturedRailsScreen: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "a", userId: "u", profileId: "p", username: "u" } as Session;
const library = (id: number) => ({ id, name: `Library ${id}`, type: "movies" }) as SiloLibrary;

let root: Root;
let host: HTMLElement;
const draw = (libraries: SiloLibrary[]) => act(async () => {
  root.render(createElement(LibraryRecommendationsScreen, { session, title: libraries[0].name, libraries, onOpen: () => undefined }));
});

beforeEach(() => {
  getLibrariesRails.mockReset();
  getLibrariesRails.mockResolvedValue([]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Recommended keeps its rows when the app redraws (#700)", () => {
  it("loads once for redraws that pass a new list of the same libraries", async () => {
    await draw([library(1)]);
    await draw([library(1)]);
    await draw([library(1)]);
    expect(getLibrariesRails).toHaveBeenCalledTimes(1);
  });

  it("loads again when the library changes", async () => {
    await draw([library(1)]);
    await draw([library(2)]);
    expect(getLibrariesRails).toHaveBeenCalledTimes(2);
    expect((getLibrariesRails.mock.calls[1][1] as SiloLibrary[])[0].id).toBe(2);
  });
});
