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
import { Hono, type Context } from "hono";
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

type CallWebhookPayload = z.infer<typeof callWebhookSchema>;

function extractClientIp(c: Context<{ Bindings: Env }>): string {
  return c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

function extractCallAuthKey(req: Request, url: URL): string {
  const header = req.headers.get("x-postback-key") || req.headers.get("authorization") || "";
  if (header) return header.replace(/^Bearer\s+/i, "").trim();
  return (url.searchParams.get("key") ?? "").trim();
}

function mapCallStatus(
  rawStatus: string,
  duration: number,
  payout: number,
): { status: string; conversionType: string } {
  const lower = rawStatus.trim().toLowerCase();
  if (lower === "rejected" || lower === "refund" || lower === "clawback" || payout < 0) {
    return { status: "rejected", conversionType: "call_qualified" };
  }
  if (payout > 0) return { status: "sale", conversionType: "conversion_paid" };
  if (duration >= QUALIFIED_CALL_MIN_DURATION_SEC) return { status: "lead", conversionType: "call_qualified" };
  return { status: lower || "lead", conversionType: "call_intent" };
}

async function checkCallRateLimit(c: Context<{ Bindings: Env }>, ip: string): Promise<Response | null> {
  if (!c.env.POSTBACK_RATE_LIMITER) return null;
  const rl = await c.env.POSTBACK_RATE_LIMITER.limit({ key: `postback-call:${ip}` });
  if (rl.success) return null;
  c.header("Retry-After", "60");
  return c.json({ ok: false, error: "rate_limited" }, 429);
}

async function parseCallWebhookBody(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; data: CallWebhookPayload } | { ok: false; response: Response }> {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return { ok: false, response: c.json({ ok: false, error: "invalid_json" }, 400) };
  }
  const parsed = callWebhookSchema.safeParse(rawBody);
  if (!parsed.success) {
    return { ok: false, response: c.json({ ok: false, error: "invalid_payload" }, 400) };
  }
  return { ok: true, data: parsed.data };
}

function buildPostbackForwardRequest(
  data: CallWebhookPayload,
  resolvedClickId: string,
  presentedKey: string,
  ip: string,
): Request {
  const mapped = mapCallStatus(data.status, data.duration, data.payout);
  const forwardUrl = new URL("https://internal.local/");
  forwardUrl.searchParams.set("subid", resolvedClickId);
  forwardUrl.searchParams.set("tid", `call:${data.call_uuid.trim()}`);
  forwardUrl.searchParams.set("payout", String(data.payout));
  forwardUrl.searchParams.set("status", mapped.status);
  forwardUrl.searchParams.set("conversion_type", mapped.conversionType);
  if (data.currency) forwardUrl.searchParams.set("currency", data.currency.trim().toUpperCase());

  return new Request(forwardUrl.toString(), {
    method: "POST",
    headers: {
      "x-postback-key": presentedKey,
      "cf-connecting-ip": ip,
    },
  });
}

postbackCallRouter.post("/", async (c) => {
  c.header("Cache-Control", "no-store");

  const ip = extractClientIp(c);
  const limited = await checkCallRateLimit(c, ip);
  if (limited) return limited;

  const presentedKey = extractCallAuthKey(c.req.raw, new URL(c.req.url));
  if (!presentedKey || !c.env.POSTBACK_KEY || !safeEqual(presentedKey, c.env.POSTBACK_KEY)) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }

  const parsed = await parseCallWebhookBody(c);
  if (!parsed.ok) return parsed.response;

  const { data } = parsed;
  const directClickId = (data.click_id ?? data.clickId ?? "").trim();
  const resolvedClickId =
    directClickId || (data.dialed_number ? await resolveClickIdByDialedNumber(c.env.DB, data.dialed_number) : null);

  if (!resolvedClickId) {
    return c.json({ ok: false, error: "click_id_not_found" }, 404);
  }

  const forwardReq = buildPostbackForwardRequest(data, resolvedClickId, presentedKey, ip);
  return postback.fetch(forwardReq, c.env, c.executionCtx);
});
