/**
 * routes/placement-telemetry.ts —— #1554 前端行为遥测采集端点（挂载在 /t/e）。
 *
 * 热路径设计（目标 P95 < 30ms）：
 * - 校验 JSON 与 Zod schema；
 * - 使用 TELEMETRY_SIGNING_SECRET（缺失时回落 ADMIN_JWT_SECRET）做 HMAC-SHA256 常量时间验签；
 * - 优先写入 Cloudflare Queues（PLACEMENT_TELEMETRY_QUEUE.send）；若队列尚未绑定则 waitUntil 降级直写 D1；
 * - 立即返回 202 Accepted。
 */
import { Hono } from "hono";
import type { Env } from "../types";
import {
  ingestPlacementTelemetryBatch,
  placementTelemetryEventSchema,
  verifyTelemetryClickId,
} from "../lib/placement-telemetry";

export const placementTelemetry = new Hono<{ Bindings: Env }>();

const SAFE_CLICK_ID_RE = /^[A-Za-z0-9_-]{8,120}$/;

function readFirstPartyClickIdFromCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith("__kcf_cid=")) continue;
    const raw = trimmed.slice("__kcf_cid=".length).trim();
    try {
      const decoded = decodeURIComponent(raw);
      return SAFE_CLICK_ID_RE.test(decoded) ? decoded : null;
    } catch {
      return null;
    }
  }
  return null;
}

placementTelemetry.post("/", async (c) => {
  c.header("Cache-Control", "no-store");

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }

  let candidate: unknown = body;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    const rec = candidate as Record<string, unknown>;
    if (typeof rec.clickId !== "string" || rec.clickId.trim().length === 0) {
      const cookieClickId = readFirstPartyClickIdFromCookie(c.req.header("cookie"));
      if (cookieClickId) {
        candidate = { ...rec, clickId: cookieClickId };
      }
    }
  }

  const parsed = placementTelemetryEventSchema.safeParse(candidate);
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const evt = { ...parsed.data, spend: 0 }; // #1689：剥离前端 spend，真实成本仅由平台 Cost Sync 写入。
  const secret = c.env.TELEMETRY_SIGNING_SECRET; // #1689：强制独立签名密钥，禁止回落 ADMIN_JWT_SECRET。
  if (!secret) {
    return c.json({ ok: false, error: "signing_secret_unconfigured" }, 503);
  }

  const sigValid = await verifyTelemetryClickId(secret, evt.clickId, evt.campaignId, evt.siteId, evt.sig, evt.exp);
  if (!sigValid) {
    return c.json({ ok: false, error: "invalid_signature" }, 401);
  }

  if (c.env.PLACEMENT_TELEMETRY_QUEUE) {
    await c.env.PLACEMENT_TELEMETRY_QUEUE.send(evt);
    return c.json({ ok: true, accepted: true, via: "queue" }, 202);
  }

  const fallback = ingestPlacementTelemetryBatch(c.env.DB, [evt]).catch((err) => {
    console.warn(
      JSON.stringify({
        event: "placement-telemetry-fallback-error",
        eventId: evt.eventId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  });

  if (typeof c.executionCtx?.waitUntil === "function") {
    c.executionCtx.waitUntil(fallback);
    return c.json({ ok: true, accepted: true, via: "waitUntil" }, 202);
  }

  await fallback;
  return c.json({ ok: true, accepted: true, via: "direct" }, 202);
});
