/**
 * feishu-callback.ts —— #985 飞书交互审批回调路由（挂载在 /api/callbacks/feishu，独立于 /api/admin/*）。
 *
 * 安全契约：
 * - 独立签名密钥 FEISHU_CALLBACK_SECRET（不得复用 ADMIN_JWT_SECRET）；
 * - 强制 5 分钟时间戳窗口（x-lark-request-timestamp）+ 常量时间签名校验（HMAC-SHA256）；
 * - 幂等审批（WHERE status = 'pending' CAS 更新），重复回调不重复执行；
 * - 仅审批/拒绝提案状态，不自动执行外部写操作。
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { reviewProposal } from "../lib/optimizer-engine";
import { batchInsertAdminLogs } from "../lib/admin-logs";

export const feishuCallback = new Hono<{ Bindings: Env }>();

const CALLBACK_WINDOW_SECONDS = 300;

const callbackBodySchema = z.object({
  proposalId: z.string().min(1).max(128),
  decision: z.enum(["approved", "rejected"]),
  reviewer: z.string().min(1).max(128).default("feishu-user"),
});

async function computeHmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signFeishuCallback(secret: string, timestampSec: string, rawBody: string): Promise<string> {
  return computeHmacHex(secret, `${timestampSec}:${rawBody}`);
}

feishuCallback.post("/proposal", async (c) => {
  c.header("Cache-Control", "no-store");
  const secret = c.env.FEISHU_CALLBACK_SECRET;
  if (!secret) return c.json({ ok: false, error: "callback secret unconfigured" }, 503);

  const tsRaw = c.req.header("x-feishu-timestamp") ?? "";
  const sigRaw = c.req.header("x-feishu-signature") ?? "";
  const tsSec = Number(tsRaw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > CALLBACK_WINDOW_SECONDS) {
    return c.json({ ok: false, error: "timestamp expired or invalid" }, 401);
  }

  const rawBody = await c.req.text();
  const expected = await signFeishuCallback(secret, tsRaw, rawBody);
  if (!timingSafeHexEqual(expected, sigRaw)) {
    return c.json({ ok: false, error: "invalid signature" }, 401);
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBody || "{}");
  } catch {
    return c.json({ ok: false, error: "invalid json body" }, 400);
  }
  const parsed = callbackBodySchema.safeParse(rawJson);
  if (!parsed.success) return c.json({ ok: false, error: "invalid callback payload" }, 400);

  const updated = await reviewProposal(
    c.env.DB,
    parsed.data.proposalId,
    parsed.data.decision,
    `feishu:${parsed.data.reviewer}`,
  );
  if (!updated) return c.json({ ok: false, error: "pending proposal not found" }, 409);

  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "sync",
      entityType: "proposal",
      entityId: parsed.data.proposalId,
      action: `feishu_${parsed.data.decision}`,
      status: 200,
      metadata: JSON.stringify({ reviewer: parsed.data.reviewer }),
    },
  ]).catch(() => {});

  return c.json({
    ok: true,
    proposalId: parsed.data.proposalId,
    decision: parsed.data.decision,
    reviewer: `feishu:${parsed.data.reviewer}`,
  });
});
