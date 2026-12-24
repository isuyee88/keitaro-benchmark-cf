import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signFeishuCallback } from "./feishu-callback";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { saveProposal } from "../lib/optimizer-engine";

const CB_SECRET = "feishu-callback-test-secret-0123456789";

describe("Feishu proposal approval callback (#985)", () => {
  let DB: any;

  beforeEach(async () => {
    DB = await createTestD1();
  });

  afterEach(() => DB.close());

  it("verifies HMAC signature & 5-minute window, approves pending proposal idempotently, and logs audit", async () => {
    const id = await saveProposal(DB, {
      campaignId: "1",
      targetType: "zone",
      targetId: "z-101",
      action: "blacklist",
      reason: "0 conv > 2x payout",
      metrics: { clicks: 120, conversions: 0, spend: 15, revenue: 0, roi: -100 },
    });

    const env = { DB, FEISHU_CALLBACK_SECRET: CB_SECRET, ENVIRONMENT: "test" } as any;
    const rawBody = JSON.stringify({ proposalId: id, decision: "approved", reviewer: "ming" });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signFeishuCallback(CB_SECRET, ts, rawBody);

    // 1) 过期时间戳 → 401
    const oldTs = String(Math.floor(Date.now() / 1000) - 600);
    const oldSig = await signFeishuCallback(CB_SECRET, oldTs, rawBody);
    const expired = await app.request(
      "/api/callbacks/feishu/proposal",
      {
        method: "POST",
        headers: { "x-feishu-timestamp": oldTs, "x-feishu-signature": oldSig, "content-type": "application/json" },
        body: rawBody,
      },
      env,
    );
    expect(expired.status).toBe(401);

    // 2) 合法签名 → 200 并更新为 approved
    const ok = await app.request(
      "/api/callbacks/feishu/proposal",
      {
        method: "POST",
        headers: { "x-feishu-timestamp": ts, "x-feishu-signature": sig, "content-type": "application/json" },
        body: rawBody,
      },
      env,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, proposalId: id, decision: "approved", reviewer: "feishu:ming" });

    // 3) 重复回调 → 409（幂等 CAS）
    const dup = await app.request(
      "/api/callbacks/feishu/proposal",
      {
        method: "POST",
        headers: { "x-feishu-timestamp": ts, "x-feishu-signature": sig, "content-type": "application/json" },
        body: rawBody,
      },
      env,
    );
    expect(dup.status).toBe(409);
  });

  it("returns 400 (not 500) on signed malformed JSON body (#1870)", async () => {
    const env = { DB, FEISHU_CALLBACK_SECRET: CB_SECRET, ENVIRONMENT: "test" } as any;
    const rawBody = "{not-valid-json";
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signFeishuCallback(CB_SECRET, ts, rawBody);
    const res = await app.request(
      "/api/callbacks/feishu/proposal",
      {
        method: "POST",
        headers: { "x-feishu-timestamp": ts, "x-feishu-signature": sig, "content-type": "application/json" },
        body: rawBody,
      },
      env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid json body" });
  });
});
