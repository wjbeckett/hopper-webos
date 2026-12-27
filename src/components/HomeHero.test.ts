// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { HomeRail, Session, SiloItem } from "../types";
import { HomeHero } from "./HomeHero";

vi.mock("../api/silo", () => ({ backdropUrl: () => "", mediaLogoUrl: () => "" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "https://silo.example.com", userId: "u", profileId: "p" } as Session;

async function line(item: SiloItem) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const rails = [{ id: "row", title: "Continue Watching", items: [item] }] as HomeRail[];
  await act(async () => { root.render(createElement(HomeHero, { session, rails })); });
  const facts = [...host.querySelectorAll(".home-featured-metadata > span")].map(span => span.textContent);
  await act(async () => root.unmount());
  host.remove();
  return facts;
}

const episode = { Id: "e", Type: "Episode", Name: "Pilot", SeriesName: "Show", ParentIndexNumber: 1, IndexNumber: 2 } as SiloItem;

describe("Home hero facts", () => {
  it("shows an episode's length after its name (#522)", async () => {
    expect(await line({ ...episode, RuntimeMinutes: 45 })).toEqual(["S01 · E02", "Pilot", "45 min"]);
  });

  it("leaves the length out when the server sends none", async () => {
    expect(await line(episode)).toEqual(["S01 · E02", "Pilot"]);
  });
});
