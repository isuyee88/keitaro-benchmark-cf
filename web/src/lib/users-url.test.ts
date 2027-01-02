import { describe, expect, it } from "vitest";
import { buildUsersSearchParams, parseUsersSearchParams } from "./users-url";

describe("users-url SearchParams roundtrip", () => {
  it("defaults to empty query and empty role when params are absent", () => {
    expect(parseUsersSearchParams(new URLSearchParams())).toEqual({ q: "", role: "" });
  });

  it("round-trips valid search query and role while preserving unrelated params", () => {
    const initial = new URLSearchParams("tab=team&foo=bar");
    const updated = buildUsersSearchParams(initial, { q: "alice", role: "member" });
    expect(updated.get("tab")).toBe("team");
    expect(updated.get("foo")).toBe("bar");
    expect(parseUsersSearchParams(updated)).toEqual({ q: "alice", role: "member" });
  });

  it("normalizes unknown role values to empty and strips cleared filters", () => {
    expect(parseUsersSearchParams(new URLSearchParams("role=superadmin&q=bob"))).toEqual({
      q: "bob",
      role: "",
    });
    const cleared = buildUsersSearchParams(new URLSearchParams("q=bob&role=administrator"), { q: "   ", role: "" });
    expect(cleared.has("q")).toBe(false);
    expect(cleared.has("role")).toBe(false);
  });
});
