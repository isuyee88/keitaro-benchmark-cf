import { describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../../types";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { queryOne } from "../../infra/db";
import { readClickAttributionFallback } from "../../lib/attribution";
import { emitOutboundSubId } from "../../lib/outbound-subid";
import { createGlobalUniqueChecker } from "./uniqueness-cookies";
import { ctaVisitorBinding } from "../../lib/cta-visitor-binding";

describe("#1947 Phase 2: ZERO_DO_HOT_PATH integration guards", () => {
  it("writes click attribution asynchronously to D1 conversion_attribution with 0 CLICK_CONTEXT_DO calls", async () => {
    const db = (await createTestD1()) as unknown as D1Database;
    const clickContextGet = vi.fn();
    const env = {
      DB: db,
      ZERO_DO_HOT_PATH: "on",
      CLICK_ID_FORMAT: "unified",
      CLICK_CONTEXT_DO: { get: clickContextGet, idFromName: vi.fn() },
    } as unknown as Env;

    const deferred: Promise<unknown>[] = [];
    const subId = await emitOutboundSubId(
      env,
      {
        clickId: "clk.zero_do_001",
        campaignId: "59",
        offerId: "12",
        flowId: "7",
        landingId: "3",
        sourceId: "2",
      },
      "legacy-token",
      (p) => deferred.push(p),
      false,
    );
    await Promise.all(deferred);

    expect(subId).toBe("clk.zero_do_001");
    expect(clickContextGet).not.toHaveBeenCalled();

    const row = await queryOne<{
      click_id: string;
      campaign_id: string;
      offer_id: string;
      flow_id: string;
      landing_id: string;
      source_id: string;
    }>(
      db,
      "SELECT click_id, campaign_id, offer_id, flow_id, landing_id, source_id FROM conversion_attribution WHERE click_id = ?",
      ["clk.zero_do_001"],
    );
    expect(row).toEqual({
      click_id: "clk.zero_do_001",
      campaign_id: "59",
      offer_id: "12",
      flow_id: "7",
      landing_id: "3",
      source_id: "2",
    });

    // End-to-end postback attribution fallback succeeds BEFORE any conversion row exists
    const fallback = await readClickAttributionFallback(db, "clk.zero_do_001");
    expect(fallback.status).toBe("found");
    if (fallback.status === "found") {
      expect(fallback.record).toMatchObject({
        campaignId: "59",
        offerId: "12",
        flowId: "7",
        landingId: "3",
        sourceId: "2",
      });
      expect(Number.isFinite(Date.parse(fallback.record.clickAt))).toBe(true);
    }
  });

  it("skips GLOBAL_UNIQUE_DO and CTA UNIQUE_DO when ZERO_DO_HOT_PATH=on", async () => {
    const uniqueGet = vi.fn();
    const globalGet = vi.fn();
    const env = {
      ZERO_DO_HOT_PATH: "on",
      UNIQUE_DO: { get: uniqueGet, idFromName: vi.fn() },
      GLOBAL_UNIQUE_DO: { get: globalGet, idFromName: vi.fn() },
    } as unknown as Env;

    const checkGlobal = createGlobalUniqueChecker(env, "198.51.100.1", "Mozilla/5.0", "SJC", 86_400_000);
    expect(await checkGlobal()).toBeNull();
    expect(globalGet).not.toHaveBeenCalled();

    const ctaBinding = await ctaVisitorBinding(
      new Request("https://p.isuyee.com/cta/tok", { headers: { cookie: "kcf_vid=abc" } }),
      env,
      {
        v: 2,
        campaignId: "59",
        flowId: "7",
        privacy: true,
        collectClicks: true,
        exp: Math.floor(Date.now() / 1000) + 600,
      } as unknown as Parameters<typeof ctaVisitorBinding>[2],
    );
    expect(ctaBinding).toBeUndefined();
    expect(uniqueGet).not.toHaveBeenCalled();
  });
});
