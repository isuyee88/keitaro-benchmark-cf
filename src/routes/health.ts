import { Hono } from "hono";
import type { Env } from "../types";
import { queryOne, type DbLike } from "../infra/db";
import { landingDeliveryProtocol } from "../../shared/landing-delivery-release";

const DB_PROBE_TIMEOUT_MS = 1000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// /api/health：健康检查。
// - 无 DB binding（纯单测/桩环境）→ 200 `{ status: "degraded", db: "unbound" }`；
// - 有 DB binding → 先做 `SELECT 1`（1000ms 超时），再读 app_meta.schema_version；
//   连通失败或超时 → 503 `{ status: "degraded", db: "error" }`，消除假绿。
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

  const db = c.env.DB as DbLike | null | undefined;
  if (!db || typeof db.prepare !== "function") {
    return c.json(
      { ...base, status: "degraded", ...(cloudflareVersion ? { cloudflareVersion } : {}), db: "unbound" },
      200,
      { "Cache-Control": "no-store" },
    );
  }

  try {
    await withTimeout(queryOne(db, "SELECT 1"), DB_PROBE_TIMEOUT_MS, "db health probe timeout");
    const row = await withTimeout(
      queryOne<{ value: string }>(db, "SELECT value FROM app_meta WHERE key = ?", ["schema_version"]),
      DB_PROBE_TIMEOUT_MS,
      "db schema_version probe timeout",
    );
    return c.json(
      { ...base, ...(cloudflareVersion ? { cloudflareVersion } : {}), db: row ? row.value : "missing-schema-version" },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch {
    return c.json(
      { ...base, status: "degraded", ...(cloudflareVersion ? { cloudflareVersion } : {}), db: "error" },
      503,
      { "Cache-Control": "no-store" },
    );
  }
});
