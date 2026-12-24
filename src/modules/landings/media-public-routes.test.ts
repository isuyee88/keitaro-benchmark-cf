import { afterEach, describe, it, expect, vi } from "vitest";

import { createLandingMediaPublicRouter } from "./media-public-routes";
import type { Env } from "../../types";

function makeMemoryCache() {
  const map = new Map<string, Response>();
  return {
    match: vi.fn(async (req: Request) => {
      const hit = map.get(req.url);
      return hit ? hit.clone() : undefined;
    }),
    put: vi.fn(async (req: Request, res: Response) => {
      map.set(req.url, res.clone());
    }),
    __map: map,
  };
}

function makeMediaBucket(bytes: Uint8Array, etag = "abc123") {
  return {
    get: vi.fn(async (key: string) => {
      if (key !== "landings/hero.webp") return null;
      return {
        body: bytes,
        etag,
        httpEtag: `"${etag}"`,
        httpMetadata: {
          contentType: "image/webp",
          cacheControl: "public, max-age=31536000, immutable",
        },
      };
    }),
  };
}

const originalCaches = (globalThis as { caches?: unknown }).caches;

afterEach(() => {
  if (originalCaches === undefined) {
    delete (globalThis as { caches?: unknown }).caches;
  } else {
    (globalThis as { caches?: unknown }).caches = originalCaches;
  }
});

describe("createLandingMediaPublicRouter edge cache & ETag/304", () => {
  it("caches R2 media in caches.default (ignoring query params) and returns 304 on If-None-Match", async () => {
    const cache = makeMemoryCache();
    (globalThis as { caches?: unknown }).caches = { default: cache };

    const bucket = makeMediaBucket(new Uint8Array([1, 2, 3, 4]), "v1-etag");
    const env = { LANDING_MEDIA: bucket } as unknown as Env;
    const app = createLandingMediaPublicRouter();

    const first = await app.request("https://p.isuyee.com/landings/hero.webp?fbclid=xyz", {}, env);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/webp");
    expect(first.headers.get("etag")).toBe('"v1-etag"');
    expect(first.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(bucket.get).toHaveBeenCalledTimes(1);

    // Second request with different query param hits edge cache without calling R2 again
    const second = await app.request("https://p.isuyee.com/landings/hero.webp?utm_source=test", {}, env);
    expect(second.status).toBe(200);
    expect(bucket.get).toHaveBeenCalledTimes(1);

    // Conditional request with matching ETag returns 304 without hitting R2
    const notMod = await app.request(
      "https://p.isuyee.com/landings/hero.webp",
      { headers: { "If-None-Match": '"v1-etag"' } },
      env,
    );
    expect(notMod.status).toBe(304);
    expect(bucket.get).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid media key and returns 404 for missing key", async () => {
    const bucket = makeMediaBucket(new Uint8Array([1, 2]));
    const env = { LANDING_MEDIA: bucket } as unknown as Env;
    const app = createLandingMediaPublicRouter();

    expect((await app.request("https://p.isuyee.com/..%2Fsecret", {}, env)).status).toBe(400);
    expect((await app.request("https://p.isuyee.com/exports/private.csv", {}, env)).status).toBe(400);
    expect((await app.request("https://p.isuyee.com/livecfg/v1/manifest.json", {}, env)).status).toBe(400);
    expect((await app.request("https://p.isuyee.com/landings/missing.png", {}, env)).status).toBe(404);
  });
});
