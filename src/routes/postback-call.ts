/**
 * Pay-Per-Call inbound webhook gateway (`POST /postback/call`, #1955 Phase 3).
 *
 * Security & ledger invariants:
 * - Enforces `POSTBACK_RATE_LIMITER` and constant-time `POSTBACK_KEY` authentication.
 * - Resolves missing `click_id` by looking up `dialed_number` in `phone_pool`.
 * - Delegates settlement & persistence to the unified `/api/postback` handler using deterministic
 *   `tid = call:<call_uuid>` so ledger atomicity (`|A-F|=0`), idempotency, negative clawbacks,
 *   and `postback_outbox` / CAPI fan-out remain 100% single-source-of-truth.
 *
 * @module routes/postback-call
 */
import { Hono } from "hono";
import { z } from "zod";
import { safeEqual } from "../lib/auth";
import { resolveClickIdByDialedNumber } from "../lib/dni-pool";
import type { Env } from "../types";
import { postback } from "./postback";

export const QUALIFIED_CALL_MIN_DURATION_SEC = 90;

export const postbackCallRouter = new Hono<{ Bindings: Env }>();

const callWebhookSchema = z.object({
  call_uuid: z.string().min(1).max(120),
  dialed_number: z.string().min(7).max(32).optional(),
  click_id: z.string().min(1).max(128).optional(),
  clickId: z.string().min(1).max(128).optional(),
  duration: z.coerce.number().min(0).default(0),
  payout: z.coerce.number().default(0),
  currency: z.string().min(3).max(8).optional(),
  status: z.string().min(1).max(40).default("completed"),
});

function extractCallAuthKey(req: Request, url: URL): string {
  const header = req.headers.get("x-postback-key") || req.headers.get("authorization") || "";
  if (header) return header.replace(/^Bearer\s+/i, "").trim();
  return (url.searchParams.get("key") ?? "").trim();
}

function mapCallStatus(rawStatus: string, duration: number, payout: number): { status: string; conversionType: string } {
  const lower = rawStatus.trim().toLowerCase();
  if (lower === "rejected" || lower === "refund" || lower === "clawback" || payout < 0) {
    return { status: "rejected", conversionType: "call_qualified" };
  }
  if (payout > 0) return { status: "sale", conversionType: "conversion_paid" };
  if (duration >= QUALIFIED_CALL_MIN_DURATION_SEC) return { status: "lead", conversionType: "call_qualified" };
  return { status: lower || "lead", conversionType: "call_intent" };
}

postbackCallRouter.post("/", async (c) => {
  c.header("Cache-Control", "no-store");

  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (c.env.POSTBACK_RATE_LIMITER) {
    const rl = await c.env.POSTBACK_RATE_LIMITER.limit({ key: `postback-call:${ip}` });
    if (!rl.success) {
      c.header("Retry-After", "60");
      return c.json({ ok: false, error: "rate_limited" }, 429);
    }
  }

  const reqUrl = new URL(c.req.url);
  const presentedKey = extractCallAuthKey(c.req.raw, reqUrl);
  if (!presentedKey || !c.env.POSTBACK_KEY || !safeEqual(presentedKey, c.env.POSTBACK_KEY)) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }

  const parsed = callWebhookSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const data = parsed.data;
  const directClickId = (data.click_id ?? data.clickId ?? "").trim();
  const resolvedClickId =
    directClickId || (data.dialed_number ? await resolveClickIdByDialedNumber(c.env.DB, data.dialed_number) : null);

  if (!resolvedClickId) {
    return c.json({ ok: false, error: "click_id_not_found" }, 404);
  }

  const mapped = mapCallStatus(data.status, data.duration, data.payout);
  const tid = `call:${data.call_uuid.trim()}`;
  const forwardUrl = new URL("https://internal.local/");
  forwardUrl.searchParams.set("subid", resolvedClickId);
  forwardUrl.searchParams.set("tid", tid);
  forwardUrl.searchParams.set("payout", String(data.payout));
  forwardUrl.searchParams.set("status", mapped.status);
  forwardUrl.searchParams.set("conversion_type", mapped.conversionType);
  if (data.currency) forwardUrl.searchParams.set("currency", data.currency.trim().toUpperCase());

  const forwardReq = new Request(forwardUrl.toString(), {
    method: "POST",
    headers: {
      "x-postback-key": presentedKey,
      "cf-connecting-ip": ip,
    },
  });

  return postback.fetch(forwardReq, c.env, c.executionCtx);
});
