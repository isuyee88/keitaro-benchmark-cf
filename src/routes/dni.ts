/**
 * CSR async DNI phone lease endpoint (`POST /api/dni/lease`, #1955 Phase 3).
 *
 * Keeps `/c/*` and R2 landing HTML hot paths 100% free of synchronous D1 writes.
 * Protected by `POSTBACK_RATE_LIMITER` to prevent pool-exhaustion abuse.
 *
 * @module routes/dni
 */
import { Hono } from "hono";
import { z } from "zod";
import { leaseDniPhoneNumber } from "../lib/dni-pool";
import type { Env } from "../types";

export const dniRouter = new Hono<{ Bindings: Env }>();

const SAFE_CLICK_ID_RE = /^[A-Za-z0-9_-]{8,120}$/;

const dniLeaseSchema = z.object({
  campaignId: z.string().min(1).max(64),
  clickId: z.string().min(1).max(128).optional(),
});

function readCookieClickId(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith("__kcf_cid=")) continue;
    try {
      const decoded = decodeURIComponent(trimmed.slice("__kcf_cid=".length).trim());
      return SAFE_CLICK_ID_RE.test(decoded) ? decoded : null;
    } catch {
      return null;
    }
  }
  return null;
}

dniRouter.post("/lease", async (c) => {
  c.header("Cache-Control", "no-store");

  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (c.env.POSTBACK_RATE_LIMITER) {
    const rl = await c.env.POSTBACK_RATE_LIMITER.limit({ key: `dni:${ip}` });
    if (!rl.success) {
      c.header("Retry-After", "60");
      return c.json({ ok: false, error: "rate_limited" }, 429);
    }
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }

  const parsed = dniLeaseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const clickId = parsed.data.clickId?.trim() || readCookieClickId(c.req.header("cookie"));
  if (!clickId) {
    return c.json({ ok: false, error: "missing_click_id" }, 400);
  }

  const lease = await leaseDniPhoneNumber(c.env.DB, parsed.data.campaignId.trim(), clickId);
  if (!lease) {
    return c.json({ ok: false, error: "no_phone_available" }, 404);
  }

  return c.json({
    ok: true,
    phoneNumber: lease.phoneNumber,
    isFallback: lease.isFallback,
    leaseExpiresAt: lease.leaseExpiresAt,
  });
});
