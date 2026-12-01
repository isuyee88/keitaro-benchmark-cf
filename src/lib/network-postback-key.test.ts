import { describe, it, expect, vi } from "vitest";
import {
  generateNetworkPostbackKey,
  globalKeyMode,
  resolveNetworkByPostbackKey,
  sha256Hex,
} from "./network-postback-key";

function dbReturning(row: Record<string, unknown> | null) {
  const bind = vi.fn((_hash: string) => ({ first: async () => row }));
  const prepare = vi.fn((_sql: string) => ({ bind }));
  return { db: { prepare } as unknown as D1Database, prepare, bind };
}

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
  it("returns npk_ key, matching digest and a non-reversible prefix", async () => {
    const a = await generateNetworkPostbackKey();
    const b = await generateNetworkPostbackKey();
    expect(a.key.startsWith("npk_")).toBe(true);
    expect(a.key).toHaveLength(4 + 64);
    expect(a.hash).toBe(await sha256Hex(a.key));
    expect(a.prefix).toBe(a.key.slice(0, 12));
    expect(a.prefix.length).toBeLessThan(a.key.length);
    expect(a.key).not.toBe(b.key);
    expect(a.hash).not.toBe(b.hash);
  });
});

describe("resolveNetworkByPostbackKey", () => {
  it("skips D1 for non-npk keys (global key path has zero extra reads)", async () => {
    const { db, prepare } = dbReturning({ id: 1, status: "active" });
    expect(await resolveNetworkByPostbackKey(db, "postback-test")).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects oversized npk input without a D1 read", async () => {
    const { db, prepare } = dbReturning({ id: 1, status: "active" });
    expect(await resolveNetworkByPostbackKey(db, "npk_" + "a".repeat(300))).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("looks up by digest, never by plaintext, and stringifies the id", async () => {
    const { db, prepare, bind } = dbReturning({ id: 7, status: "active" });
    const key = "npk_" + "b".repeat(64);
    expect(await resolveNetworkByPostbackKey(db, key)).toEqual({ networkId: "7", status: "active" });
    expect(String(prepare.mock.calls[0]?.[0])).toContain("archived_at IS NULL");
    expect(bind).toHaveBeenCalledWith(await sha256Hex(key));
  });

  it("returns null for unknown or revoked keys", async () => {
    const { db } = dbReturning(null);
    expect(await resolveNetworkByPostbackKey(db, "npk_" + "c".repeat(64))).toBeNull();
  });
});
