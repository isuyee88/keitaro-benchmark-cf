/**
 * @module src/lib/prefetch-guard.test
 * Unit tests for `main.ignorePrefetch` browser speculative prefetch/prerender detection (#1194 F8).
 */
import { describe, expect, it } from "vitest";
import { isPrefetchRequest, prefetchIgnoredResponse } from "./prefetch-guard";

function headerGetter(entries: Record<string, string | undefined>) {
  const lower = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]));
  return (name: string) => lower.get(name.toLowerCase());
}

describe("isPrefetchRequest (#1194 F8)", () => {
  it("returns false for normal navigation requests without prefetch headers", () => {
    expect(isPrefetchRequest(headerGetter({ "user-agent": "Mozilla/5.0" }))).toBe(false);
    expect(isPrefetchRequest(headerGetter({ "sec-fetch-mode": "navigate" }))).toBe(false);
  });

  it("detects Sec-Purpose prefetch and prerender headers (including structured params)", () => {
    expect(isPrefetchRequest(headerGetter({ "Sec-Purpose": "prefetch" }))).toBe(true);
    expect(isPrefetchRequest(headerGetter({ "Sec-Purpose": "prefetch;anonymous-client-ip" }))).toBe(true);
    expect(isPrefetchRequest(headerGetter({ "Sec-Purpose": "prefetch;prerender" }))).toBe(true);
  });

  it("detects legacy Purpose, X-Purpose, and X-Moz prefetch/preview headers", () => {
    expect(isPrefetchRequest(headerGetter({ Purpose: "prefetch" }))).toBe(true);
    expect(isPrefetchRequest(headerGetter({ "X-Purpose": "preview" }))).toBe(true);
    expect(isPrefetchRequest(headerGetter({ "X-Moz": "prefetch" }))).toBe(true);
  });

  it("does not misclassify unrelated header values", () => {
    expect(isPrefetchRequest(headerGetter({ "Sec-Purpose": "navigate" }))).toBe(false);
    expect(isPrefetchRequest(headerGetter({ "X-Moz": "live" }))).toBe(false);
  });

  it("builds a non-cacheable 204 response with X-Click-Ignored header", () => {
    const res = prefetchIgnoredResponse();
    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Click-Ignored")).toBe("prefetch");
  });
});
