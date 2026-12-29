import { describe, expect, it } from "vitest";
import { AD_PLATFORMS } from "../../shared/ad-platforms";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import type { Env } from "../types";
import { placements } from "./placements";

function createAdminMockDb() {
  const savedRules = new Map<string, Record<string, unknown>>();
  const auditLogs: Array<Record<string, unknown>> = [];
  const placementsMap = new Map<string, Record<string, unknown>>([
    [
      "c1:s-bot",
      {
        campaign_id: "c1",
        site_id: "s-bot",
        source_id: "taboola",
        clicks: 80,
        unique_clicks: 80,
        interactive_visitors: 5,
        total_active_dwell_ms: 80_000,
        scroll_to_offer1_count: 2,
        lp_clicks: 0,
        conversions: 0,
        spend: 18,
        revenue: 0,
        avg_payout: 30,
        status: "blocked",
        last_rule_tier: "L1",
        last_triggered_at: 1700000000000,
        updated_at: "2026-12-18T00:00:00Z",
      },
    ],
  ]);
  return {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async run() {
          if (sql.includes("INSERT INTO placement_stop_loss_rules")) {
            savedRules.set(String(bound[0]), {
              campaign_id: bound[0],
              enabled: bound[1],
              mode: bound[2],
              l1_min_clicks: bound[3],
              l1_max_avg_dwell_ms: bound[4],
              l1_min_interactive_rate: bound[5],
              l1_require_zero_lp_ctr: bound[6],
              l2_min_clicks: bound[7],
              l2_min_scroll_rate: bound[8],
              l2_lp_ctr_ratio_below_avg: bound[9],
              l2_action: bound[10],
              l3_payout_multiplier: bound[11],
              l3_default_payout: bound[12],
              l3_min_age_hours: bound[13],
              cooldown_ms: bound[14],
              platform: bound[15],
              platform_ext: bound[16],
            });
          }
          if (sql.includes("UPDATE placement_stats")) {
            const key = `${String(bound[0])}:${String(bound[1])}`;
            const cur = placementsMap.get(key);
            if (cur) {
              cur.status = "active";
              cur.last_rule_tier = null;
              cur.last_triggered_at = null;
            }
          }
          if (sql.includes("INSERT INTO placement_rule_audit_logs")) {
            auditLogs.push({
              id: bound[0],
              campaign_id: bound[1],
              site_id: bound[2],
              tier: bound[3],
              action: "unblock",
            });
          }
          return { success: true, meta: { changes: 1 } };
        },
        async first() {
          if (sql.includes("FROM placement_stop_loss_rules WHERE campaign_id = ?")) {
            return savedRules.get(String(bound[0])) ?? null;
          }
          if (sql.includes("FROM placement_stats WHERE campaign_id = ? AND site_id = ?")) {
            return placementsMap.get(`${String(bound[0])}:${String(bound[1])}`) ?? null;
          }
          return null;
        },
        async all() {
          if (sql.includes("FROM placement_stop_loss_rules")) {
            return { results: Array.from(savedRules.values()) };
          }
          if (sql.includes("FROM placement_stats")) {
            return {
              results: [
                {
                  campaign_id: "c1",
                  site_id: "s-bot",
                  source_id: "taboola",
                  clicks: 80,
                  unique_clicks: 80,
                  interactive_visitors: 5,
                  total_active_dwell_ms: 80_000,
                  scroll_to_offer1_count: 2,
                  lp_clicks: 0,
                  conversions: 0,
                  spend: 18,
                  revenue: 0,
                  avg_payout: 30,
                  status: "active",
                  last_rule_tier: null,
                  last_triggered_at: null,
                  updated_at: "2026-12-18T00:00:00Z",
                },
              ],
            };
          }
          if (sql.includes("FROM placement_rule_audit_logs")) {
            return { results: auditLogs };
          }
          return { results: [] };
        },
      };
      return stmt;
    },
    async batch() {
      return [];
    },
  };
}

describe("/api/admin/placements routes", () => {
  it("lists stats, saves dynamic rules, runs dry-run evaluate, and returns audit logs", async () => {
    const env = { DB: createAdminMockDb() } as unknown as Env;

    const putRes = await placements.request(
      "/rules/c1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled: true,
          mode: "semi_auto",
          l1MinClicks: 50,
          l1MaxAvgDwellMs: 3000,
          l1MinInteractiveRate: 0.15,
          platform: "taboola",
        }),
      },
      env,
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { ok: boolean; rule: { campaignId: string; mode: string } };
    expect(putJson.ok).toBe(true);
    expect(putJson.rule.mode).toBe("semi_auto");

    const statsRes = await placements.request("/stats?campaignId=c1", { method: "GET" }, env);
    expect(statsRes.status).toBe(200);
    const statsJson = (await statsRes.json()) as { items: Array<{ siteId: string; avgDwellMs: number }> };
    expect(statsJson.items).toHaveLength(1);
    expect(statsJson.items[0].avgDwellMs).toBe(1000);

    const evalRes = await placements.request(
      "/evaluate",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ campaignId: "c1" }) },
      env,
    );
    expect(evalRes.status).toBe(200);
    const evalJson = (await evalRes.json()) as {
      ok: boolean;
      dryRunMode: boolean;
      matches: Array<{ tier: string; siteId: string }>;
    };
    expect(evalJson.dryRunMode).toBe(true);
    expect(evalJson.matches).toHaveLength(1);
    expect(evalJson.matches[0].tier).toBe("L1");

    const auditRes = await placements.request("/audit?campaignId=c1", { method: "GET" }, env);
    expect(auditRes.status).toBe(200);
  });

  it("rejects invalid rule payload with 400", async () => {
    const env = { DB: createAdminMockDb() } as unknown as Env;
    const res = await placements.request(
      "/rules/c1",
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "bad_mode" }) },
      env,
    );
    expect(res.status).toBe(400);
  });

  it("unblocks a blocked placement and records an audit log", async () => {
    const env = { DB: createAdminMockDb() } as unknown as Env;
    const res = await placements.request(
      "/unblock",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "c1", siteId: "s-bot", reason: "false positive" }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; status: string };
    expect(json.ok).toBe(true);
    expect(json.status).toBe("active");

    const auditRes = await placements.request("/audit?campaignId=c1", { method: "GET" }, env);
    const auditJson = (await auditRes.json()) as { items: Array<{ action: string }> };
    expect(auditJson.items.some((i) => i.action === "unblock")).toBe(true);
  });

  it("returns 404 when unblocking an unknown placement", async () => {
    const env = { DB: createAdminMockDb() } as unknown as Env;
    const res = await placements.request(
      "/unblock",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "c1", siteId: "s-missing" }),
      },
      env,
    );
    expect(res.status).toBe(404);
  });

  it("scopes persist=true evaluation strictly to the requested campaignId (#1791 A5.1)", async () => {
    const evaluatedCampaignIds: string[] = [];
    const persistedCampaignIds: string[] = [];
    const mockRows = [
      {
        campaign_id: "c1",
        site_id: "s-c1",
        source_id: "taboola",
        clicks: 80,
        unique_clicks: 80,
        interactive_visitors: 5,
        total_active_dwell_ms: 80_000,
        scroll_to_offer1_count: 2,
        lp_clicks: 0,
        conversions: 0,
        spend: 18,
        revenue: 0,
        avg_payout: 30,
        status: "active",
        last_rule_tier: null,
        last_triggered_at: null,
        updated_at: "2026-12-18T00:00:00Z",
      },
      {
        campaign_id: "c2",
        site_id: "s-c2",
        source_id: "taboola",
        clicks: 80,
        unique_clicks: 80,
        interactive_visitors: 5,
        total_active_dwell_ms: 80_000,
        scroll_to_offer1_count: 2,
        lp_clicks: 0,
        conversions: 0,
        spend: 18,
        revenue: 0,
        avg_payout: 30,
        status: "active",
        last_rule_tier: null,
        last_triggered_at: null,
        updated_at: "2026-12-18T00:00:00Z",
      },
    ];
    const db = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            bound = args;
            return stmt;
          },
          async all() {
            if (sql.includes("FROM placement_stats")) {
              if (sql.includes("campaign_id = ?")) {
                const cid = String(bound[0]);
                evaluatedCampaignIds.push(cid);
                return { results: mockRows.filter((r) => r.campaign_id === cid) };
              }
              return { results: mockRows };
            }
            if (sql.includes("FROM placement_stop_loss_rules")) {
              return { results: [] };
            }
            return { results: [] };
          },
          async first() {
            return null;
          },
          async run() {
            if (sql.includes("UPDATE placement_stats")) {
              persistedCampaignIds.push(String(bound[3] ?? bound[bound.length - 2] ?? ""));
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
        return stmt;
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) await s.run();
        return [];
      },
    };
    const env = { DB: db } as unknown as Env;
    const res = await placements.request(
      "/evaluate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "c1", persist: true }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      dryRunMode: boolean;
      evaluated: number;
      matched: number;
    };
    expect(body.ok).toBe(true);
    expect(body.dryRunMode).toBe(false);
    expect(evaluatedCampaignIds).toEqual(["c1"]);
    expect(body.evaluated).toBe(1);
    expect(body.matched).toBe(1);
    expect(persistedCampaignIds.every((id) => id !== "c2")).toBe(true);
  });

  it("preloads placement rules in a single query without N+1 lookups during multi-campaign evaluate (#1746 E-10)", async () => {
    let ruleQueries = 0;
    const rows = ["c1", "c2", "c3"].map((cid) => ({
      campaign_id: cid,
      site_id: `s-${cid}`,
      source_id: "taboola",
      clicks: 80,
      unique_clicks: 80,
      interactive_visitors: 5,
      total_active_dwell_ms: 80_000,
      scroll_to_offer1_count: 2,
      lp_clicks: 0,
      conversions: 0,
      spend: 18,
      revenue: 0,
      avg_payout: 30,
      status: "active",
      last_rule_tier: null,
      last_triggered_at: null,
      updated_at: "2026-12-18T00:00:00Z",
    }));
    const db = {
      prepare(sql: string) {
        const stmt = {
          bind() {
            return stmt;
          },
          async all() {
            if (sql.includes("FROM placement_stats")) return { results: rows };
            if (sql.includes("FROM placement_stop_loss_rules")) {
              ruleQueries++;
              return {
                results: [
                  {
                    campaign_id: "*",
                    enabled: 1,
                    mode: "dry_run",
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
                    platform: "",
                  },
                ],
              };
            }
            return { results: [] };
          },
          async first() {
            if (sql.includes("FROM placement_stop_loss_rules")) ruleQueries++;
            return null;
          },
          async run() {
            return { success: true, meta: { changes: 1 } };
          },
        };
        return stmt;
      },
      async batch() {
        return [];
      },
    };
    const res = await placements.request(
      "/evaluate",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
      { DB: db } as unknown as Env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; evaluated: number; matches: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.evaluated).toBe(3);
    expect(body.matches).toHaveLength(3);
    expect(ruleQueries).toBe(1);
  });

  it("persists l3MinAgeHours, preserves stored value when omitted, allows 0, and rejects negative values (#1791 A5.2)", async () => {
    const env = { DB: createAdminMockDb() } as unknown as Env;

    // 1) Save l3MinAgeHours = 24
    const save24 = await placements.request(
      "/rules/c1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, mode: "semi_auto", l3MinAgeHours: 24 }),
      },
      env,
    );
    expect(save24.status).toBe(200);
    expect(((await save24.json()) as { rule: { l3MinAgeHours: number } }).rule.l3MinAgeHours).toBe(24);

    // 2) GET /rules reads back 24
    const list1 = (await (await placements.request("/rules", { method: "GET" }, env)).json()) as {
      items: Array<{ campaignId: string; l3MinAgeHours: number }>;
    };
    expect(list1.items.find((r) => r.campaignId === "c1")?.l3MinAgeHours).toBe(24);

    // 3) Legacy PUT updating another field without l3MinAgeHours preserves 24
    const partial = await placements.request(
      "/rules/c1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, mode: "dry_run", l1MinClicks: 80 }),
      },
      env,
    );
    expect(partial.status).toBe(200);
    expect(((await partial.json()) as { rule: { l3MinAgeHours: number } }).rule.l3MinAgeHours).toBe(24);

    // 4) Negative value rejected with 400 and does NOT overwrite 24
    const bad = await placements.request(
      "/rules/c1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, mode: "dry_run", l3MinAgeHours: -1 }),
      },
      env,
    );
    expect(bad.status).toBe(400);
    const list2 = (await (await placements.request("/rules", { method: "GET" }, env)).json()) as {
      items: Array<{ campaignId: string; l3MinAgeHours: number }>;
    };
    expect(list2.items.find((r) => r.campaignId === "c1")?.l3MinAgeHours).toBe(24);

    // 5) Explicit 0 writes 0 cleanly
    const save0 = await placements.request(
      "/rules/c1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, mode: "dry_run", l3MinAgeHours: 0 }),
      },
      env,
    );
    expect(save0.status).toBe(200);
    expect(((await save0.json()) as { rule: { l3MinAgeHours: number } }).rule.l3MinAgeHours).toBe(0);
  });

  it("persists every AD_PLATFORMS value including oddbytes and trillion in real SQLite D1 without CHECK constraint failure", async () => {
    const db = await createTestD1();
    try {
      const env = { DB: db } as unknown as Env;

      // 兼容旧行（platform_ext IS NULL）：直接按 0095 语义插入一条 taboola 历史记录
      db.exec(
        "INSERT INTO placement_stop_loss_rules (campaign_id, enabled, mode, platform) VALUES ('legacy-1', 1, 'dry_run', 'taboola')",
      );

      for (const platform of AD_PLATFORMS) {
        const res = await placements.request(
          "/rules/87",
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ enabled: true, mode: "auto", platform }),
          },
          env,
        );
        expect(res.status).toBe(200);
        const listRes = await placements.request("/rules", { method: "GET" }, env);
        expect(listRes.status).toBe(200);
        const listJson = (await listRes.json()) as { items: Array<{ campaignId: string; platform: string }> };
        expect(listJson.items.find((r) => r.campaignId === "87")?.platform).toBe(platform);
        expect(listJson.items.find((r) => r.campaignId === "legacy-1")?.platform).toBe("taboola");
      }
    } finally {
      db.close();
    }
  });
});
