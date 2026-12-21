import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  liveConfigManifestObjectKey,
  liveConfigServeToken,
  publishLiveConfigManifest,
  publishLiveConfigManifestDetailed,
  publishLiveConfigTieredSnapshot,
} from "./livecfg-serve-token";

interface StoredObj {
  body: string;
  etag: string;
}

function makeCasR2Bucket(store: Map<string, StoredObj>, opts: { failPuts?: boolean } = {}) {
  let seq = 1;
  return {
    get: vi.fn(async (key: string) => {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        etag: entry.etag,
        json: async () => JSON.parse(entry.body),
      };
    }),
    put: vi.fn(async (key: string, value: string, putOpts?: { onlyIf?: { etagMatches?: string } }) => {
      if (opts.failPuts) throw new Error("r2_write_failed");
      const current = store.get(key);
      if (putOpts?.onlyIf?.etagMatches && current?.etag !== putOpts.onlyIf.etagMatches) {
        return null;
      }
      const next = { body: value, etag: `etag-${++seq}` };
      store.set(key, next);
      return next;
    }),
  };
}

describe("#1745 livecfg manifest concurrency & partial-failure safety", () => {
  it("preserves both A and B patches when two campaigns publish concurrently", async () => {
    const secret = "test-secret";
    const token = await liveConfigServeToken(secret, "__manifest__");
    const key = liveConfigManifestObjectKey(token);
    const store = new Map<string, StoredObj>([
      [key, { body: JSON.stringify({ version: "v1", epochs: { prior: "ep0" }, updatedAt: 100 }), etag: "etag-0" }],
    ]);
    const r2 = makeCasR2Bucket(store);
    const env = { CLICK_TOKEN_SECRET: secret, LANDING_MEDIA: r2 } as unknown as Env;

    const [okA, okB] = await Promise.all([
      publishLiveConfigManifest(env, "v1", { A: "epA" }),
      publishLiveConfigManifest(env, "v1", { B: "epB" }),
    ]);
    expect(okA).toBe(true);
    expect(okB).toBe(true);

    const saved = JSON.parse(store.get(key)!.body) as { epochs: Record<string, string>; updatedAt: number };
    expect(saved.epochs).toEqual({ prior: "ep0", A: "epA", B: "epB" });
    expect(saved.updatedAt).toBeGreaterThan(100);
  });

  it("retries with R2 etag CAS when an external writer races between read and put", async () => {
    const secret = "test-secret";
    const token = await liveConfigServeToken(secret, "__manifest__");
    const key = liveConfigManifestObjectKey(token);
    const store = new Map<string, StoredObj>([
      [key, { body: JSON.stringify({ version: "v1", epochs: { prior: "ep0" }, updatedAt: 100 }), etag: "etag-1" }],
    ]);
    const r2 = makeCasR2Bucket(store);
    let injectedRace = false;
    const origGet = r2.get;
    r2.get = vi.fn(async (k: string) => {
      const res = await origGet(k);
      if (!injectedRace) {
        injectedRace = true;
        store.set(k, {
          body: JSON.stringify({ version: "v1", epochs: { prior: "ep0", ext: "epExt" }, updatedAt: 105 }),
          etag: "etag-ext",
        });
      }
      return res;
    });

    const env = { CLICK_TOKEN_SECRET: secret, LANDING_MEDIA: r2 } as unknown as Env;
    const ok = await publishLiveConfigManifest(env, "v1", { A: "epA" });
    expect(ok).toBe(true);
    const saved = JSON.parse(store.get(key)!.body) as { epochs: Record<string, string> };
    expect(saved.epochs).toEqual({ prior: "ep0", ext: "epExt", A: "epA" });
    expect(r2.put).toHaveBeenCalledTimes(2);
  });

  it("reports partial regional R2 failure as false/partial instead of false success", async () => {
    const storeUs = new Map<string, StoredObj>();
    const storeEu = new Map<string, StoredObj>();
    const r2Us = makeCasR2Bucket(storeUs);
    const r2Eu = makeCasR2Bucket(storeEu, { failPuts: true });
    const env = {
      CLICK_TOKEN_SECRET: "test-secret",
      LIVECFG_R2_US: r2Us,
      LIVECFG_R2_EU: r2Eu,
    } as unknown as Env;

    const manifestOutcome = await publishLiveConfigManifestDetailed(env, "v1", { A: "epA" });
    expect(manifestOutcome).toEqual({ ok: false, status: "partial", succeeded: 1, total: 2 });
    expect(await publishLiveConfigManifest(env, "v1", { A: "epA" })).toBe(false);
    expect(await publishLiveConfigTieredSnapshot(env, "A", { version: "v1" })).toBe(false);
  });
});
