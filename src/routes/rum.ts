// rum.ts —— #1195 真实用户测量（RUM）只读采集端点：POST /api/rum。
//
// 管理端 SPA 的 web-vitals 上报在此落地（非阻塞写 AE 独立数据集 RUM_AE）。
// 鉴权语义（#1195 第 1/4 条）：
//   - 持有有效登录 token → 记完整 metric + pathname；
//   - 未登录（登录前首屏）→ 仍接受 LCP/INP/CLS/FCP/TTFB 记 metric，但 path 记空（不记敏感）。
// 无需 requireAdmin（须在登录前可用），仅做「token 有效与否」判定；不上报 token/query/完整 URL。
import { Hono } from "hono";

import { bearerToken } from "../lib/auth";
import { verifyJwt } from "../lib/jwt";
import { parseRumReport, writeRumPoint } from "../lib/rum";
import type { Env } from "../types";

export const rum = new Hono<{ Bindings: Env }>();

/** 批量上限：打爆兜底；正常节流下每页仅 ~5-10 条。 */
export const RUM_BATCH_MAX = 50;

export function rumRateLimitKey(c: { req: { header(name: string): string | undefined } }): string {
  const ip = c.req.header("cf-connecting-ip")?.trim();
  return `rum:${ip || "anon"}`.slice(0, 128);
}

/** 低流量限流：宽松阈值；限流不可用/异常时不阻断（telemetry best-effort）。 */
async function throttled(env: Env, key: string): Promise<boolean> {
  try {
    const outcome = await env.RUM_RATE_LIMITER?.limit({ key });
    return outcome ? outcome.success === true : true;
  } catch {
    return true; // 限流器不可用 → 放行（避免把遥测变成故障源）
  }
}

/** 判定 token 是否有效（只验签，不做 DB 吊销比对——避免给遥测热路径加一次 D1 读）。 */
async function isAuthenticated(env: Env, header: string | undefined): Promise<boolean> {
  const token = bearerToken(header);
  const secret = env.ADMIN_JWT_SECRET;
  if (!token || !secret) return false;
  return (await verifyJwt(token, secret)) !== null;
}

rum.post("/", async (c) => {
  if (!(await throttled(c.env, rumRateLimitKey(c)))) {
    return c.json({ ok: false, status: 429, error: "rate_limited" }, 429);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "invalid_json" }, 400);
  }

  // 支持单条对象或批量数组（节流合并）；每条均为 { name, value, id, delta, path }。
  const items: unknown[] = Array.isArray(body) ? body : body && typeof body === "object" ? [body] : [];
  if (items.length === 0 || items.length > RUM_BATCH_MAX) {
    return c.json({ ok: false, status: 400, error: "invalid_batch" }, 400);
  }

  const authenticated = await isAuthenticated(c.env, c.req.header("authorization"));

  let recorded = 0;
  for (const item of items) {
    const parsed = parseRumReport(item, { authenticated });
    if (parsed.ok) {
      writeRumPoint(c.env.RUM_AE, parsed.report);
      recorded += 1;
    }
  }

  if (recorded === 0) {
    return c.json({ ok: false, status: 400, error: "invalid_payload" }, 400);
  }
  return c.json({ ok: true, recorded }, 200);
});
