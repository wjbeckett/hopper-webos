import { describe, expect, it } from "vitest";
import { applyTextAppearance } from "./textAppearance";

describe("applyTextAppearance", () => {
  it("writes only what it is given", () => {
    applyTextAppearance({ textScale: "x-large", textWeight: "strong", highContrast: true });
    applyTextAppearance({ highContrast: false });
    const { dataset } = document.documentElement;
    expect([dataset.textScale, dataset.textWeight, dataset.highContrast]).toEqual(["x-large", "strong", "false"]);
  });
});
