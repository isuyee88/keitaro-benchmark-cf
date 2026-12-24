// @ts-expect-error -- Node 18 vitest lacks globalThis.crypto; worker runtime has native Web Crypto
import { webcrypto } from "node:crypto";
if (!("crypto" in globalThis) || !(globalThis as { crypto?: unknown }).crypto)
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { executePlatformPlacementAction } from "./ad-platform-client";
import {
  DEFAULT_PLACEMENT_RULE,
  buildFeishuPlacementCard,
  computeCampaignLpCtrBaseline,
  evaluatePlacementRule,
  runPlacementStopLossCron,
  type PlacementStatRow,
} from "./placement-stop-loss";

function makeStat(overrides: Partial<PlacementStatRow> = {}): PlacementStatRow {
  return {
    campaignId: "camp-1",
    siteId: "site-100",
    sourceId: "taboola",
    clicks: 100,
    uniqueClicks: 100,
    interactiveVisitors: 40,
    totalActiveDwellMs: 800_000,
    scrollToOffer1Count: 45,
    lpClicks: 25,
    conversions: 0,
    spend: 20,
    revenue: 0,
    avgPayout: 30,
    status: "active",
    lastRuleTier: null,
    lastTriggeredAt: null,
    updatedAt: "2026-12-18T00:00:00Z",
    ...overrides,
  };
}

describe("evaluatePlacementRule (L1 / L2 / L3 funnel)", () => {
  it("triggers L1 blacklist for bot/misclick traffic with low dwell time", () => {
    const stat = makeStat({ clicks: 65, uniqueClicks: 65, totalActiveDwellMs: 130_000, lpClicks: 0 });
    const match = evaluatePlacementRule(stat, 0.2, DEFAULT_PLACEMENT_RULE, 1_000_000);
    expect(match).not.toBeNull();
    expect(match!.tier).toBe("L1");
    expect(match!.action).toBe("blacklist");
    expect(match!.reason).toContain("avgDwell=2.0s");
  });

  it("triggers L2 lower_bid when scroll depth or LP CTR trails campaign baseline", () => {
    const good = makeStat({ siteId: "good", clicks: 200, uniqueClicks: 200, lpClicks: 60 });
    const weak = makeStat({
      siteId: "weak",
      clicks: 140,
      uniqueClicks: 140,
      interactiveVisitors: 50,
      totalActiveDwellMs: 900_000,
      scrollToOffer1Count: 20,
      lpClicks: 10,
    });
    const baseline = computeCampaignLpCtrBaseline([good, weak]).get("camp-1")!;
    const match = evaluatePlacementRule(weak, baseline, DEFAULT_PLACEMENT_RULE, 1_000_000);
    expect(match).not.toBeNull();
    expect(match!.tier).toBe("L2");
    expect(match!.action).toBe("lower_bid");
  });

  it("triggers L3 ROI stop-loss when 0 conversions and spend >= 1.5x payout", () => {
    const healthyBehavior = makeStat({
      clicks: 80,
      uniqueClicks: 80,
      interactiveVisitors: 40,
      totalActiveDwellMs: 640_000,
      scrollToOffer1Count: 40,
      lpClicks: 20,
      spend: 48,
      conversions: 0,
      avgPayout: 30,
    });
    const match = evaluatePlacementRule(healthyBehavior, 0.25, DEFAULT_PLACEMENT_RULE, 1_000_000);
    expect(match).not.toBeNull();
    expect(match!.tier).toBe("L3");
    expect(match!.action).toBe("blacklist");
  });

  it("defers L3 stop-loss during l3MinAgeHours conversion-lag buffer", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const young = makeStat({
      clicks: 80,
      uniqueClicks: 80,
      interactiveVisitors: 40,
      totalActiveDwellMs: 640_000,
      scrollToOffer1Count: 40,
      lpClicks: 20,
      spend: 60,
      conversions: 0,
      avgPayout: 30,
      createdAt: "2026-12-18T08:00:00Z", // 4h old
    });
    const rule = { ...DEFAULT_PLACEMENT_RULE, l3MinAgeHours: 6 };
    expect(evaluatePlacementRule(young, 0.25, rule, now)).toBeNull();

    const mature = { ...young, createdAt: "2026-12-18T04:00:00Z" }; // 8h old
    const match = evaluatePlacementRule(mature, 0.25, rule, now);
    expect(match?.tier).toBe("L3");
  });

  it("respects cooldown and skips already-blocked placements", () => {
    const now = 10_000_000;
    const cooled = makeStat({
      clicks: 65,
      uniqueClicks: 65,
      totalActiveDwellMs: 65_000,
      lastRuleTier: "L1",
      lastTriggeredAt: now - 1000,
    });
    expect(evaluatePlacementRule(cooled, 0.2, DEFAULT_PLACEMENT_RULE, now)).toBeNull();

    const blocked = makeStat({ status: "blocked", spend: 500 });
    expect(evaluatePlacementRule(blocked, 0.2, DEFAULT_PLACEMENT_RULE, now)).toBeNull();
  });

  it("protects profitable converting placements from L1/L2 behavioral fuses (#1791 A5.6)", () => {
    const profitableShortDwell = makeStat({
      clicks: 65,
      uniqueClicks: 65,
      totalActiveDwellMs: 130_000,
      lpClicks: 0,
      conversions: 2,
      spend: 20,
      revenue: 30,
    });
    expect(evaluatePlacementRule(profitableShortDwell, 0.2, DEFAULT_PLACEMENT_RULE, 1_000_000)).toBeNull();

    // Even when not yet net-profitable, a converting placement skips L1 bot/misclick fuse
    const convertingLoss = makeStat({
      clicks: 65,
      uniqueClicks: 65,
      totalActiveDwellMs: 130_000,
      lpClicks: 0,
      conversions: 1,
      spend: 25,
      revenue: 10,
    });
    expect(evaluatePlacementRule(convertingLoss, 0.2, DEFAULT_PLACEMENT_RULE, 1_000_000)).toBeNull();
  });
});

describe("buildFeishuPlacementCard", () => {
  it("formats interactive card with tier, spend, dwell, and LP CTR metrics", () => {
    const match = evaluatePlacementRule(
      makeStat({ clicks: 70, uniqueClicks: 70, totalActiveDwellMs: 70_000, lpClicks: 0 }),
      0.2,
      DEFAULT_PLACEMENT_RULE,
      1_700_000_000_000,
    )!;
    const card = buildFeishuPlacementCard([match], "semi_auto", 1_700_000_000_000);
    expect(card).not.toBeNull();
    expect(card!.card.header.title.content).toContain("待人工审批");
    expect(card!.card.header.template).toBe("red");
    expect(card!.card.elements[0].text.content).toContain("site-100");
    expect(card!.card.elements[0].text.content).toContain("L1");
  });
});

describe("executePlatformPlacementAction", () => {
  it("skips outbound requests in dry_run mode and reports missing credentials safely", async () => {
    const mockFetch = vi.fn();
    const dryRes = await executePlatformPlacementAction(
      { platform: "taboola", campaignId: "1", siteId: "s1", action: "blacklist", dryRun: true },
      { taboolaAccountId: "acct", taboolaToken: "tok" },
      mockFetch as never,
    );
    expect(dryRes).toEqual({ ok: true, status: "dry_run_skipped", platform: "taboola" });
    expect(mockFetch).not.toHaveBeenCalled();

    const missRes = await executePlatformPlacementAction(
      { platform: "outbrain", campaignId: "1", siteId: "s1", action: "blacklist" },
      {},
      mockFetch as never,
    );
    expect(missRes).toEqual({ ok: false, status: "missing_credentials", platform: "outbrain" });
  });
});

describe("runPlacementStopLossCron", () => {
  it("executes dry_run without calling ad platforms and writes audit log", async () => {
    const auditWrites: unknown[][] = [];
    const statusUpdates: unknown[][] = [];
    const db = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            bound = args;
            return stmt;
          },
          async all() {
            if (sql.includes("FROM placement_stop_loss_rules")) {
              return { results: [] };
            }
            return {
              results: [
                {
                  campaign_id: "c1",
                  site_id: "bot-1",
                  source_id: "taboola",
                  clicks: 75,
                  unique_clicks: 75,
                  interactive_visitors: 2,
                  total_active_dwell_ms: 90_000,
                  scroll_to_offer1_count: 1,
                  lp_clicks: 0,
                  conversions: 0,
                  spend: 15,
                  revenue: 0,
                  avg_payout: 30,
                  status: "active",
                  last_rule_tier: null,
                  last_triggered_at: null,
                  updated_at: "2026-12-18T00:00:00Z",
                },
              ],
            };
          },
          async first() {
            return null; // fall back to default dry_run rule
          },
          async run() {
            if (sql.includes("INSERT INTO placement_rule_audit_logs")) auditWrites.push(bound);
            if (sql.includes("UPDATE placement_stats")) statusUpdates.push(bound);
            return { success: true, meta: { changes: 1 } };
          },
        };
        return stmt;
      },
      async batch() {
        return [];
      },
    };
    const mockFetch = vi.fn();
    const res = await runPlacementStopLossCron({ DB: db } as unknown as Env, 1_700_000_000_000, mockFetch as never);
    expect(res).toEqual({ evaluated: 1, matched: 1, dryRun: 1, proposed: 0, executed: 0 });
    expect(auditWrites).toHaveLength(1);
    expect(statusUpdates).toHaveLength(1);
    expect(statusUpdates[0][0]).toBe("alerted");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("enforces floor(20%) auto-block cap, LP outage guard on L3, and separates confirmed execution from mode (#1791 A5.8 & A5.10)", async () => {
    const buildCronDb = (
      rows: Array<Record<string, unknown>>,
      ruleMode: "auto" | "semi_auto" = "auto",
      platform = "taboola",
    ) => {
      const updates: Array<{ siteId: string; status: string }> = [];
      const db = {
        prepare(sql: string) {
          let bound: unknown[] = [];
          const stmt = {
            bind(...args: unknown[]) {
              bound = args;
              return stmt;
            },
            async all() {
              if (sql.includes("FROM placement_stop_loss_rules")) {
                return {
                  results: [
                    {
                      campaign_id: "*",
                      enabled: 1,
                      mode: ruleMode,
                      l1_min_clicks: 60,
                      l1_max_avg_dwell_ms: 3000,
                      l1_min_interactive_rate: 0.15,
                      l1_require_zero_lp_ctr: 1,
                      l2_min_clicks: 120,
                      l2_min_scroll_rate: 0.2,
                      l2_lp_ctr_ratio_below_avg: 0.4,
                      l2_action: "lower_bid",
                      l3_payout_multiplier: 1.5,
                      l3_default_payout: 30,
                      l3_min_age_hours: 0,
                      cooldown_ms: 21_600_000,
                      platform,
                    },
                  ],
                };
              }
              return { results: rows };
            },
            async first() {
              return null;
            },
            async run() {
              if (sql.includes("UPDATE placement_stats")) {
                updates.push({ status: String(bound[0]), siteId: String(bound[4]) });
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
          return stmt;
        },
        async batch() {
          return [];
        },
      };
      return { db, updates };
    };

    // 1) A5.8: 4 active placements (<5) → floor(4 * 0.2) = 0, so auto-blacklist downgrades to semi_auto (0 executed)
    const fourRows = [1, 2, 3, 4].map((i) => ({
      campaign_id: "c-small",
      site_id: `s-${i}`,
      source_id: "taboola",
      clicks: 80,
      unique_clicks: 80,
      interactive_visitors: 2,
      total_active_dwell_ms: 80_000,
      scroll_to_offer1_count: 1,
      lp_clicks: i === 1 ? 20 : 0, // non-zero baseline LP CTR so only cap applies
      conversions: 0,
      spend: 15,
      revenue: 0,
      avg_payout: 30,
      status: "active",
      last_rule_tier: null,
      last_triggered_at: null,
      updated_at: "2026-12-18T00:00:00Z",
    }));
    const small = buildCronDb(fourRows, "auto", "taboola");
    const mockFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const smallRes = await runPlacementStopLossCron(
      { DB: small.db, TABOOLA_ACCOUNT_ID: "acc", TABOOLA_ACCESS_TOKEN: "tok" } as unknown as Env,
      1_700_000_000_000,
      mockFetch as never,
    );
    expect(smallRes.executed).toBe(0);
    expect(smallRes.proposed).toBe(smallRes.matched);
    expect(mockFetch).not.toHaveBeenCalled();

    // 2) A5.8: 5 active placements with baseline LP CTR === 0 → LP outage downgrades L3 to semi_auto too
    const outageRows = [1, 2, 3, 4, 5].map((i) => ({
      campaign_id: "c-outage",
      site_id: `s-${i}`,
      source_id: "taboola",
      clicks: 30, // below L1/L2 min clicks
      unique_clicks: 30,
      interactive_visitors: 20,
      total_active_dwell_ms: 300_000,
      scroll_to_offer1_count: 20,
      lp_clicks: 0,
      conversions: 0,
      spend: i === 1 ? 60 : 5, // s-1 hits L3
      revenue: 0,
      avg_payout: 30,
      status: "active",
      last_rule_tier: null,
      last_triggered_at: null,
      updated_at: "2026-12-18T00:00:00Z",
    }));
    const outage = buildCronDb(outageRows, "auto", "taboola");
    const outageRes = await runPlacementStopLossCron(
      { DB: outage.db, TABOOLA_ACCOUNT_ID: "acc", TABOOLA_ACCESS_TOKEN: "tok" } as unknown as Env,
      1_700_000_000_000,
      mockFetch as never,
    );
    expect(outageRes.matched).toBe(1);
    expect(outageRes.proposed).toBe(1);
    expect(outageRes.executed).toBe(0);

    // 3) A5.10: 6 active placements (cap = floor(1.2) = 1), auto mode, missing credentials → executed MUST be 0
    const sixRows = [1, 2, 3, 4, 5, 6].map((i) => ({
      campaign_id: "c-nocred",
      site_id: `s-${i}`,
      source_id: "taboola",
      clicks: i === 1 ? 80 : 20,
      unique_clicks: i === 1 ? 80 : 20,
      interactive_visitors: 10,
      total_active_dwell_ms: i === 1 ? 80_000 : 200_000,
      scroll_to_offer1_count: 10,
      lp_clicks: i === 1 ? 0 : 10,
      conversions: 0,
      spend: 15,
      revenue: 0,
      avg_payout: 30,
      status: "active",
      last_rule_tier: null,
      last_triggered_at: null,
      updated_at: "2026-12-18T00:00:00Z",
    }));
    const noCred = buildCronDb(sixRows, "auto", "taboola");
    const noCredRes = await runPlacementStopLossCron(
      { DB: noCred.db } as unknown as Env, // missing TABOOLA credentials
      1_700_000_000_000,
      mockFetch as never,
    );
    expect(noCredRes.matched).toBe(1);
    expect(noCredRes.executed).toBe(0);
    expect(noCred.updates[0]?.status).toBe("alerted");
  });
});
