import { afterEach, describe, expect, it } from "vitest";
import { takeBackRepeats } from "./heldBack";

/** Stands in for App's Back handler, which listens in the bubble phase. */
const reached: KeyboardEvent[] = [];
const app = (event: KeyboardEvent) => { reached.push(event); };

function press(type: "keydown" | "keyup", key: string, repeat = false) {
  document.body.dispatchEvent(new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true }));
}

describe("takeBackRepeats (#703)", () => {
  window.addEventListener("keydown", app);
  afterEach(() => {
    press("keyup", "Escape");
    reached.length = 0;
  });

  it("keeps a held Back's repeats from the page behind the popup it closed", () => {
    takeBackRepeats();
    press("keydown", "Escape", true);
    press("keydown", "Escape", true);
    expect(reached).toHaveLength(0);
  });

  it("lets Back through again once it is let go", () => {
    takeBackRepeats();
    press("keydown", "Escape", true);
    press("keyup", "Escape");
    press("keydown", "Escape");
    expect(reached).toHaveLength(1);
  });

  it("stops at a new press if the key-up never came", () => {
    takeBackRepeats();
    press("keydown", "Escape");
    press("keydown", "Escape", true);
    expect(reached).toHaveLength(2);
  });

  it("leaves other keys alone", () => {
    takeBackRepeats();
    press("keydown", "ArrowDown", true);
    expect(reached).toHaveLength(1);
  });
});
