import { describe, it, expect, vi } from "vitest";

import { readLandingSiteIndex, readSiteFile, replaceLandingSite } from "./store";
import type { Env } from "../../types";

function makeKv() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    __store: store,
  };
}

function makeR2() {
  const objects = new Map<string, { bytes: Uint8Array; etag: string; contentType?: string }>();
  let seq = 0;
  return {
    put: vi.fn(
      async (
        key: string,
        value: string | Uint8Array | ArrayBuffer,
        opts?: { httpMetadata?: { contentType?: string } },
      ) => {
        const bytes =
          typeof value === "string"
            ? new TextEncoder().encode(value)
            : value instanceof Uint8Array
              ? new Uint8Array(value)
              : new Uint8Array(value);
        const etag = `etag-${++seq}`;
        objects.set(key, { bytes, etag, contentType: opts?.httpMetadata?.contentType });
        return { key, etag };
      },
    ),
    get: vi.fn(async (key: string) => {
      const hit = objects.get(key);
      if (!hit) return null;
      return {
        key,
        etag: hit.etag,
        httpEtag: `"${hit.etag}"`,
        arrayBuffer: async () => hit.bytes.slice().buffer,
        json: async () => JSON.parse(new TextDecoder().decode(hit.bytes)),
      };
    }),
    delete: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) objects.delete(k);
    }),
    __objects: objects,
  };
}

const enc = new TextEncoder();
const dec = new TextDecoder();

describe("landing-site/store R2-first with KV fallback", () => {
  it("stores unpacked site files as raw binary in R2 with versioned keys and cleans up prior version", async () => {
    const kv = makeKv();
    const r2 = makeR2();
    const env = { LANDING_PAGE_CACHE: kv, LANDING_MEDIA: r2 } as unknown as Env;

    const idx1 = await replaceLandingSite(env, "lp-r2", [
      { path: "index.html", type: "text/html; charset=utf-8", bytes: enc.encode("<h1>v1</h1>") },
      { path: "assets/app.css", type: "text/css; charset=utf-8", bytes: enc.encode("body{color:blue}") },
    ]);
    expect(idx1.storage).toBe("r2");
    expect(idx1.version).toBeTruthy();
    expect(idx1.files[0].etag).toBeTruthy();
    expect(kv.put).not.toHaveBeenCalled();

    const loadedIdx = await readLandingSiteIndex(env, "lp-r2");
    expect(loadedIdx?.storage).toBe("r2");
    expect(loadedIdx?.version).toBe(idx1.version);

    const css = await readSiteFile(env, "lp-r2", "assets/app.css", loadedIdx);
    expect(css && dec.decode(css)).toBe("body{color:blue}");

    const idx2 = await replaceLandingSite(env, "lp-r2", [
      { path: "index.html", type: "text/html; charset=utf-8", bytes: enc.encode("<h1>v2</h1>") },
    ]);
    expect(idx2.version).not.toBe(idx1.version);
    expect(r2.__objects.has(`landing-sites/lp-r2/v/${idx1.version}/assets/app.css`)).toBe(false);
    expect(r2.__objects.has(`landing-sites/lp-r2/v/${idx1.version}/index.html`)).toBe(false);
    expect(r2.__objects.has(`landing-sites/lp-r2/v/${idx2.version}/index.html`)).toBe(true);
  });

  it("reads legacy KV site when R2 has no index, and reclaims KV keys after re-upload to R2", async () => {
    const kv = makeKv();
    const kvOnlyEnv = { LANDING_PAGE_CACHE: kv } as unknown as Env;
    await replaceLandingSite(kvOnlyEnv, "lp-mig", [
      { path: "index.html", type: "text/html; charset=utf-8", bytes: enc.encode("legacy") },
    ]);
    expect(kv.__store.size).toBe(2);

    const r2 = makeR2();
    const bothEnv = { LANDING_PAGE_CACHE: kv, LANDING_MEDIA: r2 } as unknown as Env;
    const legacyRead = await readSiteFile(bothEnv, "lp-mig", "index.html");
    expect(legacyRead && dec.decode(legacyRead)).toBe("legacy");

    const migrated = await replaceLandingSite(bothEnv, "lp-mig", [
      { path: "index.html", type: "text/html; charset=utf-8", bytes: enc.encode("r2-now") },
    ]);
    expect(migrated.storage).toBe("r2");
    expect(kv.__store.size).toBe(0);
    const r2Read = await readSiteFile(bothEnv, "lp-mig", "index.html", migrated);
    expect(r2Read && dec.decode(r2Read)).toBe("r2-now");
  });
});
