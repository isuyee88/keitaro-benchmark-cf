import { Hono } from "hono";
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { landingDeliveryProtocol } from "../../shared/landing-delivery-release";

// /api/health：健康检查。M1 只读探测 app_meta（若 DB binding 可用）。
// DB 不可用时降级 degraded 但仍返回 200 —— 不破坏 M1 判据「dev 起 200」。
export const health = new Hono<{ Bindings: Env }>();

health.get("/", async (c) => {
  const metadata = c.env.CF_VERSION_METADATA;
  const base = {
    status: "ok",
    version: "0.1.0",
    ts: new Date().toISOString(),
    environment: c.env.ENVIRONMENT || "unknown",
    landingDeliveryProtocol: landingDeliveryProtocol(c.env),
  };
  const cloudflareVersion = metadata
    ? { id: metadata.id, tag: metadata.tag, timestamp: metadata.timestamp }
    : undefined;

  try {
    const row = await queryOne<{ value: string }>(c.env.DB, "SELECT value FROM app_meta WHERE key = ?", [
      "schema_version",
    ]);
    return c.json(
      { ...base, ...(cloudflareVersion ? { cloudflareVersion } : {}), db: row ? row.value : "missing-schema-version" },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch {
    return c.json(
      { ...base, status: "degraded", ...(cloudflareVersion ? { cloudflareVersion } : {}), db: "unreachable" },
      200,
      { "Cache-Control": "no-store" },
    );
  }
});
