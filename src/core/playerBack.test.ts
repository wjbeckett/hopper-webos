import { describe, expect, it } from "vitest";
import { playerBack, type PlayerBackState } from "./playerBack";

const playing: PlayerBackState = { upNext: false, menu: false, seeking: false, bufferingPill: false, skipPill: false, qualityOffer: false, controls: true, paused: false, started: true, party: false };

describe("playerBack", () => {
  it("hides the controls while playing, then leaves", () => {
    expect(playerBack(playing)).toBe("controls");
    expect(playerBack({ ...playing, controls: false })).toBe("leave");
  });

  it("leaves at once while paused, before anything played and with the connection lost", () => {
    expect(playerBack({ ...playing, paused: true })).toBe("leave");
    expect(playerBack({ ...playing, started: false })).toBe("leave");
  });

  it("opens a party's lobby where it would leave", () => {
    expect(playerBack({ ...playing, party: true })).toBe("controls");
    expect(playerBack({ ...playing, party: true, controls: false })).toBe("lobby");
    expect(playerBack({ ...playing, party: true, paused: true })).toBe("lobby");
  });

  it("puts a channel in the corner where it would leave (#662)", () => {
    expect(playerBack({ ...playing, channel: true })).toBe("controls");
    expect(playerBack({ ...playing, channel: true, controls: false })).toBe("corner");
    expect(playerBack({ ...playing, channel: true, paused: true })).toBe("corner");
    expect(playerBack({ ...playing, channel: true, menu: true })).toBe("menu");
  });

  it("answers what is on top first", () => {
    const all: PlayerBackState = { ...playing, upNext: true, menu: true, seeking: true, bufferingPill: true, skipPill: true, qualityOffer: true };
    expect(playerBack(all)).toBe("upNext");
    expect(playerBack({ ...all, upNext: false })).toBe("menu");
    expect(playerBack({ ...all, upNext: false, menu: false })).toBe("seek");
    expect(playerBack({ ...all, upNext: false, menu: false, seeking: false })).toBe("bufferingPill");
    expect(playerBack({ ...playing, skipPill: true, qualityOffer: true })).toBe("skipPill");
    expect(playerBack({ ...playing, controls: false, qualityOffer: true })).toBe("qualityOffer");
  });
});
