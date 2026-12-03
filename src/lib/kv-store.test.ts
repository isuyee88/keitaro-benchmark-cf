import { describe, expect, it, vi } from "vitest";
import {
  KV_MIN_EXPIRATION_TTL_SECONDS,
  deleteKvKey,
  readKvJson,
  readKvText,
  writeKvJson,
  writeKvText,
} from "./kv-store";

describe("kv-store unified KV helper", () => {
  it("reads JSON safely and returns null on missing or corrupt JSON", async () => {
    const kv = {
      get: vi.fn(async (k: string) => (k === "good" ? JSON.stringify({ a: 1 }) : k === "bad" ? "{bad" : null)),
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    };
    expect(await readKvJson<{ a: number }>(kv, "good")).toEqual({ a: 1 });
    expect(await readKvJson(kv, "bad")).toBeNull();
    expect(await readKvJson(kv, "missing")).toBeNull();
    expect(await readKvText(undefined, "any")).toBeNull();
  });

  it("enforces Cloudflare minimum expirationTtl (60s) and swallows write/delete errors", async () => {
    const kv = {
      get: vi.fn(async () => {
        throw new Error("kv down");
      }),
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {
        throw new Error("delete failed");
      }),
    };
    expect(await readKvText(kv, "k")).toBeNull();
    expect(await writeKvJson(kv, "k", { ok: true }, 10)).toBe(true);
    expect(kv.put).toHaveBeenCalledWith("k", JSON.stringify({ ok: true }), {
      expirationTtl: KV_MIN_EXPIRATION_TTL_SECONDS,
    });
    expect(await writeKvText(undefined, "k", "v")).toBe(false);
    expect(await deleteKvKey(kv, "k")).toBe(false);
  });
});
