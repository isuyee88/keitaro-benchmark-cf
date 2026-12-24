import { describe, expect, it } from "vitest";
import type { R2Bucket } from "@cloudflare/workers-types";
import { Hono } from "hono";
import type { Env } from "../../types";
import {
  deleteLandingMedia,
  detectImageMimeFromMagicBytes,
  isValidMediaKey,
  listLandingMedia,
  uploadLandingMedia,
} from "./r2-media";
import { createLandingMediaPublicRouter } from "../../modules/landings/media-public-routes";

function makeMockR2(): R2Bucket {
  const store = new Map<
    string,
    { body: Uint8Array; httpMetadata?: { contentType?: string; cacheControl?: string }; etag: string }
  >();
  return {
    put: async (
      key: string,
      value: ArrayBuffer | ArrayBufferView | string,
      opts?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
    ) => {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const etag = `etag-${store.size + 1}`;
      store.set(key, { body: bytes, httpMetadata: opts?.httpMetadata, etag });
      return { key, size: bytes.byteLength, etag } as unknown as Awaited<ReturnType<R2Bucket["put"]>>;
    },
    get: async (key: string) => {
      const hit = store.get(key);
      if (!hit) return null;
      return {
        key,
        body: hit.body,
        etag: hit.etag,
        httpMetadata: hit.httpMetadata,
      } as unknown as Awaited<ReturnType<R2Bucket["get"]>>;
    },
    list: async (opts?: { prefix?: string; limit?: number }) => {
      const objects = [...store.entries()]
        .filter(([k]) => !opts?.prefix || k.startsWith(opts.prefix))
        .slice(0, opts?.limit ?? 50)
        .map(([key, v]) => ({
          key,
          size: v.body.byteLength,
          uploaded: new Date("2026-12-15T00:00:00Z"),
          httpMetadata: v.httpMetadata,
        }));
      return { objects, truncated: false } as unknown as Awaited<ReturnType<R2Bucket["list"]>>;
    },
    delete: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  } as unknown as R2Bucket;
}

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

describe("PR-2: R2 着陆页富媒体存储与安全分发", () => {
  it("魔数校验识别合法 PNG/JPEG/WEBP 并拒绝 SVG/HTML 伪装", () => {
    expect(detectImageMimeFromMagicBytes(PNG_HEADER)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(isValidMediaKey("landings/123-abc.png")).toBe(true);
    expect(isValidMediaKey("../secret.txt")).toBe(false);
    expect(isValidMediaKey("/abs/path.png")).toBe(false);
    expect(isValidMediaKey("exports/550e8400-e29b-41d4-a716-446655440000.csv")).toBe(false);
    expect(isValidMediaKey("livecfg/v1/manifest.json")).toBe(false);
    expect(isValidMediaKey("landing-zips/1.zip")).toBe(false);
    expect(isValidMediaKey("landing-sites/1/index.html")).toBe(false);
  });

  it("uploadLandingMedia / listLandingMedia / deleteLandingMedia 完整生命周期", async () => {
    const bucket = makeMockR2();
    const bad = await uploadLandingMedia(
      bucket,
      new TextEncoder().encode("<svg><script>1</script></svg>"),
      "image/svg+xml",
    );
    expect(bad.ok).toBe(false);

    const ok = await uploadLandingMedia(bucket, PNG_HEADER, "image/png");
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.media.url).toBe(`/lp/media/${ok.media.key}`);
    expect(ok.media.contentType).toBe("image/png");

    const listed = await listLandingMedia(bucket);
    expect(listed.length).toBe(1);
    expect(listed[0]?.key).toBe(ok.media.key);

    expect(await deleteLandingMedia(bucket, "../bad")).toBe(false);
    expect(await deleteLandingMedia(bucket, ok.media.key)).toBe(true);
    expect((await listLandingMedia(bucket)).length).toBe(0);
  });

  it("/lp/media/:key 返回严格 CSP sandbox、nosniff 与 immutable 缓存头", async () => {
    const bucket = makeMockR2();
    const uploaded = await uploadLandingMedia(bucket, PNG_HEADER, "image/png");
    expect(uploaded.ok).toBe(true);
    if (!uploaded.ok) return;

    const app = new Hono<{ Bindings: Env }>().route("/lp/media", createLandingMediaPublicRouter());
    const env = { LANDING_MEDIA: bucket } as unknown as Env;

    const res = await app.request(`/lp/media/${uploaded.media.key}`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cache-control")).toContain("immutable");

    const miss = await app.request("/lp/media/landings/missing.png", {}, env);
    expect(miss.status).toBe(404);
  });
});
