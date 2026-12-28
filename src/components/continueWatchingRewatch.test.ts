// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { FeaturedRailsScreen } from "./FeaturedRailsScreen";
import { applyWatchedState, publishWatchState } from "../core/watchState";
import type { HomeRail, Session, SiloItem } from "../types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const session = { serverUrl: "https://silo.example.com", accessToken: "a", userId: "u", username: "", profileId: "p" } as Session;
const rewatch: SiloItem = { Id: "barbie", Name: "Barbie", Type: "Movie", UserData: { Played: true, PlaybackPositionTicks: 30_000_000_000 } } as SiloItem;
const fresh: SiloItem = { Id: "elf", Name: "Elf", Type: "Movie", UserData: { Played: false, PlaybackPositionTicks: 10_000_000_000 } } as SiloItem;
const rails: HomeRail[] = [{ id: "cw", title: "Continue Watching", items: [rewatch, fresh] }];

const cards = () => Array.from(document.querySelectorAll<HTMLElement>(".media-rail [data-media-id], .media-rail [data-id]")).map(card => card.dataset.mediaId ?? card.dataset.id);

describe("Continue Watching keeps rewatches", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("shows a card the server sent marked played, and drops one finished on this TV", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(FeaturedRailsScreen, { rails, session, onOpen: () => undefined, errorTitle: "", onRetry: () => undefined, retrying: false, emptyTitle: "", emptyDescription: "" })); });
    expect(cards()).toEqual(["barbie", "elf"]);
    await act(async () => { publishWatchState(applyWatchedState(fresh, true)); });
    expect(cards()).toEqual(["barbie"]);
    await act(async () => { root.unmount(); });
  });
});
