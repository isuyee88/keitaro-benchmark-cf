import { describe, expect, it } from "vitest";
import { canSelectEntityReference } from "./entity-reference";

describe("relation target eligibility", () => {
  it.each([{ archived_at: "2026-11-13" }, { status: "archived" }, { state: "archived" }])(
    "excludes either archive representation: %j",
    (row) => {
      expect(canSelectEntityReference(row)).toBe(false);
    },
  );
  it.each([{ status: "paused" }, { state: "inactive" }, { status: "active", archived_at: null }])(
    "preserves draft target eligibility: %j",
    (row) => {
      expect(canSelectEntityReference(row)).toBe(true);
    },
  );
  it("does not pin an unresolved selected object as an eligible candidate", () => {
    expect(canSelectEntityReference(undefined)).toBe(false);
  });
  it("requires active candidates for active delivery even if the catalog contains paused rows", () => {
    expect(canSelectEntityReference({ status: "paused" }, "active")).toBe(false);
    expect(canSelectEntityReference({ state: "paused" }, "active")).toBe(false);
    expect(canSelectEntityReference({ status: "active" }, "active")).toBe(true);
    expect(canSelectEntityReference({ state: "active" }, "active")).toBe(true);
  });
});
