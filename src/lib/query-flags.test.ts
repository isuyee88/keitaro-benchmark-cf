import { describe, expect, it } from "vitest";
import { queryFlags } from "./query-flags";

describe("queryFlags", () => {
  it("flags ad click ids and utm without storing raw query", () => {
    const f = queryFlags(new URL("https://p.example/c/t?gclid=abc&utm_source=x&s1=y"));
    expect(f).toEqual({ hasAdClickId: true, hasUtm: true, paramCount: 3 });
  });
  it("handles missing urls", () => {
    expect(queryFlags(undefined)).toEqual({ hasAdClickId: false, hasUtm: false, paramCount: 0 });
  });
});
