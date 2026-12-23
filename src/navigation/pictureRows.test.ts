import { beforeEach, describe, expect, it } from "vitest";
import { movePictureRows } from "./pictureRows";

const button = (id: string, extra = "") => `<button id="${id}" data-tv-focusable="true" ${extra}></button>`;
const row = (...cards: string[]) => `<div class="player-picture-row" data-picture-row="true"><div class="rail-strip">${cards.join("")}</div></div>`;
const focus = (id: string) => document.getElementById(id)!.focus();
const move = (...keys: string[]) => { keys.forEach(key => movePictureRows(`Arrow${key}`)); return document.activeElement?.id; };

describe("movePictureRows", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div data-hud-pane="Episodes">${row(button("s1"), button("s2", "data-row-entry"), button("s3"))}${row()}${row(button("e1"), button("e2"), button("off", "disabled"))}</div>${button("elsewhere")}`;
  });

  it("steps along a row and stops at its ends", () => {
    focus("e1");
    expect(move("Left")).toBe("e1");
    expect(move("Right", "Right", "Right")).toBe("e2");
  });

  it("goes up and down onto a row's marked control, else its first, past empty rows", () => {
    focus("e2");
    expect(move("Up")).toBe("s2");
    expect(move("Up")).toBe("s2");
    expect(move("Down")).toBe("e1");
    expect(move("Down")).toBe("e1");
  });

  it("leaves focus outside a row to the menu", () => {
    focus("elsewhere");
    expect(movePictureRows("ArrowDown")).toBe(false);
    expect(document.activeElement?.id).toBe("elsewhere");
  });
});
