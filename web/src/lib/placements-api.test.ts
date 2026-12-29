import { describe, expect, it } from "vitest";
import { formatSiteIdsForExclusion } from "./placements-api";

describe("formatSiteIdsForExclusion", () => {
  it("deduplicates, trims, drops empty/unknown entries, and joins by newline", () => {
    expect(formatSiteIdsForExclusion([" dom-1 ", "dom-2", "dom-1", "", "unknown", "  ", "dom-3"])).toBe(
      "dom-1\ndom-2\ndom-3",
    );
  });

  it("returns empty string when no valid site IDs are present", () => {
    expect(formatSiteIdsForExclusion(["", "unknown"])).toBe("");
  });
});
