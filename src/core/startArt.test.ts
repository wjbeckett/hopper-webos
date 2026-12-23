import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SiloItem } from "../types";
import { offerStartArt, resetStartArt, startArtFor } from "./startArt";

const HASH = "1QcSHQRnh493V4dIh4eXh1h4kJUI";
/** Addresses the page has finished loading; anything else is still on its way. */
let ready: Set<string>;
let asked: string[];
class FakeImage {
  src = "";
  dropped = false;
  get complete() { return ready.has(this.src); }
  get naturalWidth() { return this.complete ? 100 : 0; }
  removeAttribute() { this.dropped = true; }
}
const made: FakeImage[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  resetStartArt();
  ready = new Set(["/b.jpg", "/l.png"]);
  asked = [];
  made.length = 0;
  vi.stubGlobal("Image", class extends FakeImage { constructor() { super(); made.push(this); asked.push("image"); } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const film = { Id: "m1", Name: "F", Type: "Movie", BackdropThumbhash: HASH } as SiloItem;
const episode = { Id: "e1", Name: "E", Type: "Episode", SeriesId: "s1", BackdropThumbhash: HASH, BackdropIsEpisodeStill: true } as SiloItem;

describe("what the player shows while a title starts (#445)", () => {
  it("takes the page's backdrop and logo, and asks for no picture of its own", () => {
    offerStartArt("m1", { backdrop: "/b.jpg", logo: "/l.png", hash: HASH });
    const before = asked.length;
    const art = startArtFor(film);
    expect(art).toMatchObject({ backdrop: "/b.jpg", logo: "/l.png" });
    expect(art.wash).toMatch(/^data:image/);
    expect(asked.length).toBe(before);
  });

  it("leaves out what the page hadn't finished loading", () => {
    ready.delete("/b.jpg");
    offerStartArt("m1", { backdrop: "/b.jpg", logo: "/l.png", hash: HASH });
    expect(startArtFor(film)).toMatchObject({ backdrop: "", logo: "/l.png" });
  });

  it("uses the ThumbHash alone for a title started from a card, and nothing where there is none", () => {
    offerStartArt("other", { backdrop: "/b.jpg", logo: "/l.png" });
    expect(startArtFor(film)).toMatchObject({ backdrop: "", logo: "" });
    expect(startArtFor(film).wash).toMatch(/^data:image/);
    expect(startArtFor({ ...film, BackdropThumbhash: undefined })).toEqual({ backdrop: "", logo: "", wash: "" });
  });

  it("never shows an episode's still, which the profile may hide", () => {
    expect(startArtFor(episode).wash).toBe("");
    expect(startArtFor({ ...episode, BackdropIsEpisodeStill: undefined }).wash).toBe("");
    expect(startArtFor({ ...episode, BackdropIsEpisodeStill: false }).wash).toMatch(/^data:image/);
  });

  it("keeps the logo and the ThumbHash for the next episode, and lets the backdrop go", () => {
    const leave = offerStartArt("s1", { backdrop: "/b.jpg", logo: "/l.png", hash: HASH });
    leave();
    // The player's code may still be loading: the page's artwork is there for a moment more.
    expect(startArtFor(episode).backdrop).toBe("/b.jpg");
    vi.advanceTimersByTime(3000);
    const next = startArtFor({ ...episode, Id: "e2" });
    expect(next).toMatchObject({ backdrop: "", logo: "/l.png" });
    expect(next.wash).toMatch(/^data:image/);
  });

  it("drops a picture still loading when its page goes", () => {
    ready.clear();
    offerStartArt("m1", { backdrop: "/b.jpg", logo: "/l.png" })();
    vi.advanceTimersByTime(3000);
    expect(made.map(image => image.dropped)).toEqual([true, true]);
  });
});
