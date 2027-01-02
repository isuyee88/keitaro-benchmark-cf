// @ts-expect-error -- Node 18 vitest lacks globalThis.crypto; worker runtime has native Web Crypto
import { webcrypto } from "node:crypto";
if (!("crypto" in globalThis) || !(globalThis as { crypto?: unknown }).crypto)
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
import { describe, expect, it, vi } from "vitest";
import { signTelemetryClickId } from "../lib/placement-telemetry";
import type { Env } from "../types";
import { placementTelemetry } from "./placement-telemetry";

describe("POST /t/e placementTelemetry route", () => {
  const secret = "route-signing-secret";

  it("rejects invalid signature with 401", async () => {
    const res = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId: "e-bad",
          clickId: "clk-1",
          sig: "deadbeef",
          campaignId: "1",
          siteId: "site-1",
          eventType: "pageview",
        }),
      },
      { TELEMETRY_SIGNING_SECRET: secret, DB: {} } as unknown as Env,
    );
    expect(res.status).toBe(401);
  });

  it("enqueues valid signed event to PLACEMENT_TELEMETRY_QUEUE and returns 202", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const sig = await signTelemetryClickId(secret, "clk-99", "camp-9", "site-77");
    const res = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId: "e-ok-1",
          clickId: "clk-99",
          sig,
          campaignId: "camp-9",
          siteId: "site-77",
          eventType: "engagement",
          dwellMs: 5200,
          interacted: true,
        }),
      },
      {
        TELEMETRY_SIGNING_SECRET: secret,
        PLACEMENT_TELEMETRY_QUEUE: { send },
        DB: {},
      } as unknown as Env,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, accepted: true, via: "queue" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].spend).toBe(0);
  });

  it("refuses ADMIN_JWT_SECRET fallback when TELEMETRY_SIGNING_SECRET is missing (#1689)", async () => {
    const res = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId: "e-no-secret",
          clickId: "clk-1",
          sig: "abcd",
          campaignId: "1",
          siteId: "site-1",
          eventType: "pageview",
        }),
      },
      { ADMIN_JWT_SECRET: "admin-secret", DB: {} } as unknown as Env,
    );
    expect(res.status).toBe(503);
  });

  it("strips client-supplied spend and rejects expired exp timestamps (#1689)", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const expiredExp = Date.now() - 1000;
    const expiredSig = await signTelemetryClickId(secret, "clk-exp", "camp-9", "site-77", expiredExp);
    const res = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId: "e-exp",
          clickId: "clk-exp",
          sig: expiredSig,
          exp: expiredExp,
          campaignId: "camp-9",
          siteId: "site-77",
          eventType: "pageview",
          spend: 999,
        }),
      },
      {
        TELEMETRY_SIGNING_SECRET: secret,
        PLACEMENT_TELEMETRY_QUEUE: { send },
        DB: {},
      } as unknown as Env,
    );
    expect(res.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("falls back to first-party __kcf_cid cookie when clickId is omitted and verifies HMAC (#1955 Phase 2)", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const cookieCid = "clk_fp_1234567890";
    const sig = await signTelemetryClickId(secret, cookieCid, "camp-9", "site-77");
    const res = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `other=1; __kcf_cid=${cookieCid}`,
        },
        body: JSON.stringify({
          eventId: "e-tel-1",
          sig,
          campaignId: "camp-9",
          siteId: "site-77",
          eventType: "call_intent",
          hasHumanInput: true,
          callIntent: true,
        }),
      },
      {
        TELEMETRY_SIGNING_SECRET: secret,
        PLACEMENT_TELEMETRY_QUEUE: { send },
        DB: {},
      } as unknown as Env,
    );
    expect(res.status).toBe(202);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].clickId).toBe(cookieCid);
    expect(send.mock.calls[0][0].eventType).toBe("call_intent");
  });

  it("rejects malformed __kcf_cid cookie with 400 and mismatched cookie HMAC with 401", async () => {
    const env = { TELEMETRY_SIGNING_SECRET: secret, DB: {} } as unknown as Env;
    const malformed = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "__kcf_cid=%ZZbad" },
        body: JSON.stringify({
          eventId: "e-bad-cookie",
          sig: "deadbeef",
          campaignId: "camp-9",
          siteId: "site-77",
          eventType: "call_intent",
        }),
      },
      env,
    );
    expect(malformed.status).toBe(400);

    const wrongSig = await signTelemetryClickId(secret, "other_click_1234", "camp-9", "site-77");
    const tampered = await placementTelemetry.request(
      "/",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "__kcf_cid=clk_fp_1234567890" },
        body: JSON.stringify({
          eventId: "e-tampered-cookie",
          sig: wrongSig,
          campaignId: "camp-9",
          siteId: "site-77",
          eventType: "call_intent",
        }),
      },
      env,
    );
    expect(tampered.status).toBe(401);
  });
});
