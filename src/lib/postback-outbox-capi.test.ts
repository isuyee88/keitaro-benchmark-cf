import { describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { writePostbackConversion } from "./conversions";
import { drainPostbackOutbox, retryPostbackOutboxItem } from "./postback-outbox";
import { saveCapiConfig } from "./capi/config";
import { runCapiAutoDispatch } from "./capi/dispatch";
import { buildCapiOutboxRequests, isUnifiedCapiOutboxEnabled } from "./postback-outbox-capi";
import type { Env } from "../types";

describe("unified postback_outbox for CAPI channels (#1746 C2-5)", () => {
  it("enqueues S2S and CAPI rows atomically, isolates permanent 400 to dead without blocking next event, and supports retry", async () => {
    const db = await createTestD1();
    await saveCapiConfig(db, {
      schemaVersion: 1,
      facebook: { enabled: true, sourceId: "pixel-123", eventName: "Purchase", testEventCode: "" },
      tiktok: { enabled: false, sourceId: "", eventName: "CompletePayment", testEventCode: "" },
      google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
      reddit: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    });
    const capiEnv = { FB_CAPI_ACCESS_TOKEN: "fb-secret-token" };
    const config = {
      schemaVersion: 1 as const,
      facebook: { enabled: true, sourceId: "pixel-123", eventName: "Purchase", testEventCode: "" },
      tiktok: { enabled: false, sourceId: "", eventName: "CompletePayment", testEventCode: "" },
      google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
      reddit: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    };

    const recBad = {
      conversionId: "conv-bad-400",
      clickId: "clk-1",
      campaignId: "10",
      offerId: "20",
      status: "sale",
      revenue: 15,
      currency: "USD",
    };
    const recGood = {
      conversionId: "conv-good-200",
      clickId: "clk-2",
      campaignId: "10",
      offerId: "20",
      status: "sale",
      revenue: 25,
      currency: "USD",
    };

    const badReqs = buildCapiOutboxRequests(recBad, config, capiEnv, "USD");
    const goodReqs = buildCapiOutboxRequests(recGood, config, capiEnv, "USD");
    expect(badReqs).toHaveLength(1);
    expect(badReqs[0].channel).toBe("fb_capi");

    await writePostbackConversion(db, recBad, badReqs);
    await writePostbackConversion(db, recGood, goodReqs);

    let calls = 0;
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      const body = String(init?.body ?? "");
      if (body.includes("conv-bad-400")) {
        return new Response(JSON.stringify({ error: { message: "Invalid event parameter" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
    });

    const now = Date.now() + 60_000;
    const drained = await drainPostbackOutbox(db, {
      now: () => now,
      capiEnv,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(calls).toBe(2);
    expect(drained.attempted).toBe(2);
    expect(drained.delivered).toBe(1);
    expect(drained.failed).toBe(1);

    const rows = (
      await db
        .prepare("SELECT id, conversion_id, channel, state, last_status, last_error FROM postback_outbox ORDER BY id")
        .all()
    ).results as Array<{
      id: number;
      conversion_id: string;
      channel: string;
      state: string;
      last_status: number;
      last_error: string | null;
    }>;
    expect(rows).toMatchObject([
      {
        conversion_id: "conv-bad-400",
        channel: "fb_capi",
        state: "failed",
        last_status: 400,
        last_error: "[dead-letter] Invalid event parameter",
      },
      { conversion_id: "conv-good-200", channel: "fb_capi", state: "delivered", last_status: 200, last_error: null },
    ]);

    // Dead-lettered CAPI row can be manually re-queued via existing retryPostbackOutboxItem
    const retried = await retryPostbackOutboxItem(db, rows[0].id, now + 1000);
    expect(retried.ok).toBe(true);
  });

  it("short-circuits legacy runCapiAutoDispatch when CAPI_USE_UNIFIED_OUTBOX=1", async () => {
    expect(isUnifiedCapiOutboxEnabled({ CAPI_USE_UNIFIED_OUTBOX: "1" })).toBe(true);
    expect(isUnifiedCapiOutboxEnabled({ CAPI_USE_UNIFIED_OUTBOX: "0" })).toBe(false);
    const db = await createTestD1();
    const summaries = await runCapiAutoDispatch({
      DB: db,
      CAPI_USE_UNIFIED_OUTBOX: "1",
    } as unknown as Env);
    expect(summaries).toEqual([]);
  });
});
