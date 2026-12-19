// routes/branding.ts —— F7 #6：Logo/Favicon 上传、公开读取与清除。
// 写：/api/admin/branding（由 app.ts 的 requireAdmin 统一守卫）。
// 读：/api/branding/<kind> 公开，供壳层、登录页与 favicon 直接引用；按魔数识别类型。
import { Hono } from "hono";

import type { Env } from "../types";
import { deleteKvKey } from "../infra/cache";
import {
  BRANDING_KINDS,
  BRANDING_MAX_BYTES,
  BRANDING_TYPES,
  brandingUrl,
  fromBase64,
  invalidateBrandingMemo,
  isBrandingKind,
  readAsset,
  toMeta,
  validateAsset,
  writeAsset,
  type BrandingKind,
} from "../lib/branding";

const ASSET_CACHE = "public, max-age=300";
// 用户上传的 SVG 可能在直接打开时执行脚本：CSP sandbox + nosniff 阻断同源执行。
const ASSET_SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
};

async function readBoth(env: Env) {
  const [logo, favicon] = await Promise.all(BRANDING_KINDS.map((k) => readAsset(env.LANDING_PAGE_CACHE, k)));
  return { logo, favicon };
}

export const branding = new Hono<{ Bindings: Env }>();

branding.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const { logo, favicon } = await readBoth(c.env);
  return c.json({ ok: true, logo: logo ? toMeta(logo) : null, favicon: favicon ? toMeta(favicon) : null });
});

branding.get("/:kind", async (c) => {
  const kind = c.req.param("kind");
  if (!isBrandingKind(kind)) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const asset = await readAsset(c.env.LANDING_PAGE_CACHE, kind);
  if (!asset) return c.json({ ok: false, status: 404, error: "not configured" }, 404);

  const headers = {
    ...ASSET_SECURITY,
    ETag: asset.etag,
    "Cache-Control": ASSET_CACHE,
  };
  if (c.req.header("if-none-match") === asset.etag) return c.body(null, 304, headers);

  const bytes = fromBase64(asset.data);
  return c.body(bytes.buffer as ArrayBuffer, 200, {
    ...headers,
    "Content-Type": asset.mime,
    "Content-Length": String(bytes.length),
  });
});

export const adminBranding = new Hono<{ Bindings: Env }>();

adminBranding.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const { logo, favicon } = await readBoth(c.env);
  return c.json({
    ok: true,
    assets: { logo: logo ? toMeta(logo) : null, favicon: favicon ? toMeta(favicon) : null },
    limits: {
      maxBytes: BRANDING_MAX_BYTES,
      types: BRANDING_TYPES,
      urls: { logo: brandingUrl("logo"), favicon: brandingUrl("favicon") },
    },
  });
});

adminBranding.put("/:kind", async (c) => {
  c.header("Cache-Control", "no-store");
  const raw = c.req.param("kind");
  if (!isBrandingKind(raw)) return c.json({ ok: false, status: 400, error: "kind must be logo or favicon" }, 400);
  const kind = raw as BrandingKind;

  const declared = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > BRANDING_MAX_BYTES) {
    return c.json({ ok: false, status: 413, error: `file exceeds ${BRANDING_MAX_BYTES} bytes` }, 413);
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await c.req.arrayBuffer());
  } catch {
    return c.json({ ok: false, status: 400, error: "binary body required" }, 400);
  }
  if (bytes.length === 0) return c.json({ ok: false, status: 400, error: "file is empty" }, 400);
  if (bytes.length > BRANDING_MAX_BYTES) {
    return c.json({ ok: false, status: 413, error: `file exceeds ${BRANDING_MAX_BYTES} bytes` }, 413);
  }

  const check = validateAsset(bytes, kind);
  if (!check.ok) return c.json({ ok: false, status: 415, error: check.error }, 415);

  try {
    const asset = await writeAsset(c.env.LANDING_PAGE_CACHE, kind, check.mime!, bytes);
    return c.json({ ok: true, asset: toMeta(asset) });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "branding write failed" }, 502);
  }
});

adminBranding.delete("/:kind", async (c) => {
  c.header("Cache-Control", "no-store");
  const raw = c.req.param("kind");
  if (!isBrandingKind(raw)) return c.json({ ok: false, status: 400, error: "kind must be logo or favicon" }, 400);
  try {
    await deleteKvKey(c.env.LANDING_PAGE_CACHE, `branding:${raw}`);
    invalidateBrandingMemo(c.env.LANDING_PAGE_CACHE, raw);
    return c.json({ ok: true, deleted: true });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "branding delete failed" }, 502);
  }
});
