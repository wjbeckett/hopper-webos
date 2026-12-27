import { describe, expect, it } from "vitest";
import { cornerKept, cornerKey, pickWhileCornered, waitingBack } from "./liveCorner";

describe("pickWhileCornered", () => {
  it("brings the playing channel back full screen without tuning it again", () => {
    expect(pickWhileCornered("ch1", "ch1")).toBe("expand");
  });

  it("tunes another channel", () => {
    expect(pickWhileCornered("ch1", "ch2")).toBe("tune");
  });
});

describe("waitingBack", () => {
  it("docks a channel that is tuning, between programs or failed to tune", () => {
    expect(waitingBack({ status: "tuning" })).toBe("corner");
    expect(waitingBack({ status: "unavailable", reason: "between", retryAt: 0 })).toBe("corner");
    expect(waitingBack({ status: "unavailable", reason: "no_program", retryAt: 0 })).toBe("corner");
    expect(waitingBack({ status: "error", retryAt: 0 })).toBe("corner");
  });

  it("leaves a channel that is gone", () => {
    expect(waitingBack({ status: "not_found" })).toBe("leave");
  });
});

describe("cornerKept", () => {
  it("keeps the corner only on the Live TV page", () => {
    expect(cornerKept("liveTv")).toBe(true);
    expect(cornerKept("home")).toBe(false);
    expect(cornerKept("settings")).toBe(false);
  });
});

describe("cornerKey", () => {
  it("moves between the picture and the close button", () => {
    expect(cornerKey("ArrowRight", "expand", "guide")).toBe("close");
    expect(cornerKey("ArrowLeft", "close", "guide")).toBe("expand");
    expect(cornerKey("ArrowRight", "close", "guide")).toBeNull();
  });

  it("goes back to the cards on the left only on On Now", () => {
    expect(cornerKey("ArrowLeft", "expand", "on_now")).toBe("content");
    expect(cornerKey("ArrowLeft", "expand", "guide")).toBeNull();
  });

  it("goes down to the page and up to the top menu", () => {
    expect(cornerKey("ArrowDown", "close", "guide")).toBe("content");
    expect(cornerKey("ArrowUp", "expand", "on_now")).toBe("menu");
    expect(cornerKey("Enter", "expand", "guide")).toBeNull();
  });
});
