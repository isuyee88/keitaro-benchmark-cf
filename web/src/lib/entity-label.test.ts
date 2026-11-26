import { describe, expect, it } from "vitest";

import { entityLabel } from "./entity-label";

describe("entityLabel", () => {
  it("combines name and id", () => {
    expect(entityLabel("Offer A", "12")).toBe("Offer A (12)");
  });

  it("falls back to a hash id and an empty marker", () => {
    expect(entityLabel("", "12")).toBe("#12");
    expect(entityLabel(undefined, "12")).toBe("#12");
    expect(entityLabel("Offer A", "")).toBe("—");
    expect(entityLabel("Offer A", null)).toBe("—");
    expect(entityLabel("Offer A", "—")).toBe("—");
  });
});
