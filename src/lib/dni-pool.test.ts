import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  leaseDniPhoneNumber,
  normalizeE164Phone,
  resolveClickIdByDialedNumber,
  upsertPhonePoolNumber,
} from "./dni-pool";
import { dniRouter } from "../routes/dni";
import { postbackCallRouter } from "../routes/postback-call";
import type { Env } from "../types";

describe("#1955 Phase 3: Pay-Per-Call CSR async DNI pool & /postback/call", () => {
  it("normalizes E.164 numbers and leases LRU pool numbers with static fallback when saturated", async () => {
    expect(normalizeE164Phone("+1 (800) 555-0199")).toBe("+18005550199");
    expect(normalizeE164Phone("123")).toBeNull();

    const db = (await createTestD1()) as unknown as D1Database;
    await upsertPhonePoolNumber(db, { phoneNumber: "+18005550101", campaignId: "84", isFallback: false });
    await upsertPhonePoolNumber(db, { phoneNumber: "+18005550102", campaignId: "84", isFallback: false });
    await upsertPhonePoolNumber(db, { phoneNumber: "+18005550199", campaignId: "84", isFallback: true });

    const now = 1_800_000_000;
    const first = await leaseDniPhoneNumber(db, "84", "clk_visitor_001", { nowSec: now });
    expect(first?.isFallback).toBe(false);
    expect(first?.phoneNumber).toBe("+18005550101");

    // Re-request by same clickId returns existing lease idempotently
    const same = await leaseDniPhoneNumber(db, "84", "clk_visitor_001", { nowSec: now + 30 });
    expect(same?.phoneNumber).toBe("+18005550101");

    const second = await leaseDniPhoneNumber(db, "84", "clk_visitor_002", { nowSec: now + 60 });
    expect(second?.isFallback).toBe(false);
    expect(second?.phoneNumber).toBe("+18005550102");

    // Pool saturated -> falls back to static number without throwing
    const saturated = await leaseDniPhoneNumber(db, "84", "clk_visitor_003", { nowSec: now + 120 });
    expect(saturated?.isFallback).toBe(true);
    expect(saturated?.phoneNumber).toBe("+18005550199");

    // Reverse lookup resolves assigned click_id from dialed_number
    expect(await resolveClickIdByDialedNumber(db, "+1 (800) 555-0102")).toBe("clk_visitor_002");
    expect(await resolveClickIdByDialedNumber(db, "+18005550199")).toBeNull();
  });

  it("serves POST /api/dni/lease with __kcf_cid cookie fallback and enforces auth on POST /postback/call", async () => {
    const db = (await createTestD1()) as unknown as D1Database;
    await upsertPhonePoolNumber(db, { phoneNumber: "+18005550201", campaignId: "99", isFallback: false });
    const env = {
      DB: db,
      POSTBACK_KEY: "test-secret-key",
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
    } as unknown as Env;

    const leaseRes = await dniRouter.request(
      "/lease",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "__kcf_cid=clk_cookie_99999" },
        body: JSON.stringify({ campaignId: "99" }),
      },
      env,
    );
    expect(leaseRes.status).toBe(200);
    const leaseJson = (await leaseRes.json()) as { ok: boolean; phoneNumber: string };
    expect(leaseJson.ok).toBe(true);
    expect(leaseJson.phoneNumber).toBe("+18005550201");

    // Unauthorized call webhook must be rejected with 401
    const unauth = await postbackCallRouter.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ call_uuid: "call-1", dialed_number: "+18005550201", duration: 120, payout: 15 }),
      },
      env,
    );
    expect(unauth.status).toBe(401);

    // Unknown dialed number with valid key returns 404
    const notFound = await postbackCallRouter.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-postback-key": "test-secret-key" },
        body: JSON.stringify({ call_uuid: "call-2", dialed_number: "+18005559999", duration: 120, payout: 15 }),
      },
      env,
    );
    expect(notFound.status).toBe(404);
  });
});
