import { describe, it, expect, vi } from "vitest";
import {
  generateNetworkPostbackKey,
  globalKeyMode,
  isPlainAlphanumericKey,
  resolveNetworkByPostbackKey,
  sha256Hex,
} from "./network-postback-key";

function dbReturning(row: Record<string, unknown> | null) {
  const bind = vi.fn((_hash: string) => ({ first: async () => row }));
  const prepare = vi.fn((_sql: string) => ({ bind }));
  return { db: { prepare } as unknown as D1Database, prepare, bind };
}

describe("isPlainAlphanumericKey", () => {
  it("accepts only 10-24 [A-Za-z0-9]; rejects dashes/underscore/too long", () => {
    expect(isPlainAlphanumericKey("Abc1234567")).toBe(true); // 10
    expect(isPlainAlphanumericKey("A1b2C3d4E5f6G7h8I9j0")).toBe(true); // 20
    expect(isPlainAlphanumericKey("A1b2C3d4E5f6G7h8I9j0k1")).toBe(true); // 24
    expect(isPlainAlphanumericKey("short")).toBe(false); // <10
    expect(isPlainAlphanumericKey("npk_abcdefgh")).toBe(false); // underscore/too short
    expect(isPlainAlphanumericKey("ABC-DEF-123")).toBe(false); // dash
    expect(isPlainAlphanumericKey("A1b2C3d4E5f6G7h8I9j0k1l2n3p4")).toBe(false); // >24
  });
});

describe("globalKeyMode", () => {
  it("defaults to allow and only accepts warn/deny", () => {
    expect(globalKeyMode(undefined)).toBe("allow");
    expect(globalKeyMode("")).toBe("allow");
    expect(globalKeyMode("bogus")).toBe("allow");
    expect(globalKeyMode("WARN")).toBe("warn");
    expect(globalKeyMode(" deny ")).toBe("deny");
  });
});

describe("generateNetworkPostbackKey", () => {
  it("returns a 10-24 pure-alnum key, matching digest and a non-reversible prefix", async () => {
    const a = await generateNetworkPostbackKey();
    const b = await generateNetworkPostbackKey();
    expect(a.key).toMatch(/^[A-Za-z0-9]{10,24}$/);
    expect(isPlainAlphanumericKey(a.key)).toBe(true);
    expect(a.hash).toBe(await sha256Hex(a.key));
    expect(a.prefix).toBe(a.key.slice(0, 8));
    expect(a.prefix.length).toBeLessThan(a.key.length);
    expect(a.key).toHaveLength(20);
    expect(a.key).not.toBe(b.key);
    expect(a.hash).not.toBe(b.hash);
  });
});

describe("resolveNetworkByPostbackKey", () => {
  it("skips D1 for keys that are neither alnum 10-24 nor legacy npk_ (global path zero extra reads)", async () => {
    const { db, prepare } = dbReturning({ id: 1, status: "active" });
    expect(await resolveNetworkByPostbackKey(db, "postback-test-with-dash-2026")).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects malformed/oversized input without a D1 read", async () => {
    const { db, prepare } = dbReturning({ id: 1, status: "active" });
    expect(await resolveNetworkByPostbackKey(db, "npk_" + "a".repeat(300))).toBeNull();
    expect(await resolveNetworkByPostbackKey(db, "A1b2C3d4E5f6G7h8I9j0k1l2m3")).toBeNull(); // >24 alnum
    expect(prepare).not.toHaveBeenCalled();
  });

  it("looks up a new alnum key by digest, never by plaintext, and stringifies the id", async () => {
    const { db, prepare, bind } = dbReturning({ id: 7, status: "active" });
    const key = "A1b2C3d4E5f6"; // 12-char alnum
    expect(await resolveNetworkByPostbackKey(db, key)).toEqual({ networkId: "7", status: "active" });
    expect(String(prepare.mock.calls[0]?.[0])).toContain("archived_at IS NULL");
    expect(bind).toHaveBeenCalledWith(await sha256Hex(key));
  });

  it("resolves legacy #666 npk_ keys (back-compat)", async () => {
    const { db, bind } = dbReturning({ id: 3, status: "active" });
    const legacy = "npk_" + "d".repeat(64);
    expect(await resolveNetworkByPostbackKey(db, legacy)).toEqual({ networkId: "3", status: "active" });
    expect(bind).toHaveBeenCalledWith(await sha256Hex(legacy));
  });

  it("returns null for unknown or revoked keys", async () => {
    const { db } = dbReturning(null);
    expect(await resolveNetworkByPostbackKey(db, "Zz9y8Xx7w6")).toBeNull();
  });
});
