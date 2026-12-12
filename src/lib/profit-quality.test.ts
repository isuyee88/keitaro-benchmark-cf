// profit-quality.test.ts —— Task 3: 多币种本位币聚合、汇率完整度与 ProfitDataQuality 闸门测试。
import { afterEach, describe, expect, it } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { conversionsSummarySql } from "./report";
import { queryGroupedConversions } from "./report-metrics";
import { loadStatsSummary } from "./stats-summary";
import { runDailyReconciliation } from "./reconciliation";
import { loadConversionsForDispatch } from "./capi";
import { defaultSettings, type ConversionTypes } from "./settings";
import { evaluateProfitDataQuality } from "./profit-quality";
import type { Env } from "../types";

const SINCE = "2026-11-14T00:00:00.000Z";
const UNTIL = "2026-11-15T00:00:00.000Z";
const DEFAULT_TYPES = (defaultSettings("conversion_types") as ConversionTypes).items;

function mockAnalyticsSql(clicks = 100, uniques = 80, cost = 50) {
  return {
    query: async () => ({ data: [{ clicks: String(clicks), uniques: String(uniques), cost: String(cost) }] }),
  };
}

function mockRuntimeKv(currency = "USD", conversionTypes = DEFAULT_TYPES) {
  return {
    get: async () =>
      JSON.stringify({
        version: 1,
        main: { currency },
        conversionTypes,
      }),
  };
}

describe("evaluateProfitDataQuality", () => {
  it("returns safeForAutoOptimize=true when fx is complete, cost mapped/covered, and cohort mature", () => {
    const q = evaluateProfitDataQuality({
      unconvertedCount: 0,
      mappedSpend: 96,
      unmappedSpend: 0,
      windowEndIso: "2026-11-14T00:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 24,
    });
    expect(q).toEqual({
      fxComplete: true,
      unconvertedCount: 0,
      costCoverageRatio: 1,
      unmappedSpend: 0,
      maturityStatus: "mature",
      safeForAutoOptimize: true,
      blockReasons: [],
      dataAsOf: "2026-11-16T00:00:00.000Z",
    });
  });

  it("blocks auto-optimize with fx_incomplete when unconvertedCount > 0", () => {
    const q = evaluateProfitDataQuality({
      unconvertedCount: 1,
      mappedSpend: 100,
      unmappedSpend: 0,
      windowEndIso: "2026-11-14T00:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 0,
    });
    expect(q.fxComplete).toBe(false);
    expect(q.unconvertedCount).toBe(1);
    expect(q.safeForAutoOptimize).toBe(false);
    expect(q.blockReasons).toEqual(["fx_incomplete"]);
  });

  it("blocks auto-optimize on immature cohort and unmappedSpend / low cost coverage", () => {
    const q = evaluateProfitDataQuality({
      unconvertedCount: 0,
      mappedSpend: 80,
      unmappedSpend: 20,
      minCostCoverageRatio: 0.95,
      windowEndIso: "2026-11-15T20:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 24,
    });
    expect(q.fxComplete).toBe(true);
    expect(q.costCoverageRatio).toBe(0.8);
    expect(q.unmappedSpend).toBe(20);
    expect(q.maturityStatus).toBe("immature");
    expect(q.safeForAutoOptimize).toBe(false);
    expect(q.blockReasons).toEqual(["cost_unmapped", "cost_coverage_low", "revenue_immature"]);
  });

  it("marks maturity unknown and blocks when maturityLagHours or windowEndIso is missing/invalid", () => {
    const q = evaluateProfitDataQuality({
      unconvertedCount: 0,
      mappedSpend: 0,
      unmappedSpend: 0,
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: null,
    });
    expect(q.costCoverageRatio).toBeNull();
    expect(q.maturityStatus).toBe("unknown");
    expect(q.safeForAutoOptimize).toBe(false);
    expect(q.blockReasons).toEqual(["maturity_unknown"]);
  });

  it("treats maturityLagHours=0 as mature when windowEndIso is valid even if windowEndIso is in the future", () => {
    const q = evaluateProfitDataQuality({
      unconvertedCount: 0,
      mappedSpend: 50,
      unmappedSpend: 0,
      windowEndIso: "2026-11-16T01:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 0,
    });
    expect(q.maturityStatus).toBe("mature");
    expect(q.safeForAutoOptimize).toBe(true);
    expect(q.blockReasons).toEqual([]);
  });

  it("handles unmappedSpend > 0 even when costCoverageRatio meets threshold", () => {
    const q = evaluateProfitDataQuality({
      unconvertedCount: 0,
      mappedSpend: 98,
      unmappedSpend: 2,
      minCostCoverageRatio: 0.95,
      windowEndIso: "2026-11-14T00:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 12,
    });
    expect(q.costCoverageRatio).toBe(0.98);
    expect(q.safeForAutoOptimize).toBe(false);
    expect(q.blockReasons).toEqual(["cost_unmapped"]);
  });

  it("fails closed on NaN, Infinity, or negative mappedSpend / unmappedSpend", () => {
    const base = {
      unconvertedCount: 0,
      windowEndIso: "2026-11-14T00:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 24,
    };
    const cases = [
      { mappedSpend: Number.NaN, unmappedSpend: 0 },
      { mappedSpend: 100, unmappedSpend: Number.NaN },
      { mappedSpend: Number.POSITIVE_INFINITY, unmappedSpend: 0 },
      { mappedSpend: 100, unmappedSpend: Number.NEGATIVE_INFINITY },
      { mappedSpend: -10, unmappedSpend: 0 },
      { mappedSpend: 100, unmappedSpend: -5 },
    ];
    for (const spend of cases) {
      const q = evaluateProfitDataQuality({ ...base, ...spend });
      expect(q.costCoverageRatio).toBeNull();
      expect(q.unmappedSpend).toBe(0);
      expect(q.safeForAutoOptimize).toBe(false);
      expect(q.blockReasons).toContain("cost_coverage_low");
    }
  });

  it("validates minCostCoverageRatio with Number.isFinite and clamps to [0, 1]", () => {
    const base = {
      unconvertedCount: 0,
      mappedSpend: 90,
      unmappedSpend: 10,
      windowEndIso: "2026-11-14T00:00:00.000Z",
      nowIso: "2026-11-16T00:00:00.000Z",
      maturityLagHours: 24,
    };
    // NaN / Infinity default back to 0.95 -> 0.9 < 0.95 triggers cost_coverage_low
    const qNaN = evaluateProfitDataQuality({ ...base, minCostCoverageRatio: Number.NaN });
    expect(qNaN.blockReasons).toEqual(["cost_unmapped", "cost_coverage_low"]);
    const qInf = evaluateProfitDataQuality({ ...base, minCostCoverageRatio: Number.POSITIVE_INFINITY });
    expect(qInf.blockReasons).toEqual(["cost_unmapped", "cost_coverage_low"]);

    // Clamped to 1: 1.5 -> 1 -> 1.0 coverage passes coverage check
    const qAboveOne = evaluateProfitDataQuality({
      ...base,
      mappedSpend: 100,
      unmappedSpend: 0,
      minCostCoverageRatio: 1.5,
    });
    expect(qAboveOne.safeForAutoOptimize).toBe(true);
    expect(qAboveOne.blockReasons).toEqual([]);

    // Clamped to 0: -0.5 -> 0 -> 0.9 coverage passes coverage check (only cost_unmapped remains)
    const qBelowZero = evaluateProfitDataQuality({ ...base, minCostCoverageRatio: -0.5 });
    expect(qBelowZero.blockReasons).toEqual(["cost_unmapped"]);
  });
});

describe("multi-currency account-currency aggregation alignment", () => {
  const dbs: Array<Awaited<ReturnType<typeof createTestD1>>> = [];
  afterEach(() => dbs.splice(0).forEach((db) => db.close()));

  it("sums USD 100 + EUR 50 (revenue_account=55) to 155 across conversionsSummarySql, loadStatsSummary, report-metrics, and I1 reconciliation", async () => {
    const db = await createTestD1();
    dbs.push(db);
    db.raw
      .prepare(
        `INSERT INTO conversions (
           conversion_id, click_id, campaign_id, status, conversion_type,
           revenue, payout, currency, account_currency, revenue_account, payout_account, created_at
         ) VALUES
         ('c-usd', 'k-1', '10', 'approved', 'sale', 100, 100, 'USD', 'USD', 100, 100, '2026-11-14T06:00:00.000Z'),
         ('c-eur', 'k-2', '10', 'approved', 'sale', 50, 40, 'EUR', 'USD', 55, 44, '2026-11-14T07:00:00.000Z')`,
      )
      .run();

    // 1) conversionsSummarySql
    const summaryRow = db.raw.prepare(conversionsSummarySql(DEFAULT_TYPES, true, "USD")).get(SINCE, UNTIL) as Record<
      string,
      number
    >;
    expect(summaryRow.revenue).toBe(155);
    expect(summaryRow.payout).toBe(144);
    expect(summaryRow.unconverted_count).toBe(0);

    // 2) report-metrics grouped query
    const grouped = await queryGroupedConversions(db, ["campaignId"], SINCE, undefined, UNTIL, DEFAULT_TYPES);
    expect(grouped).toHaveLength(1);
    expect(grouped?.[0].revenue).toBe(155);
    expect(grouped?.[0].payout).toBe(144);

    // 3) loadStatsSummary
    const env = {
      DB: db,
      ANALYTICS_SQL: mockAnalyticsSql(100, 80, 50),
      DOMAIN_CONFIG_CACHE: mockRuntimeKv("USD"),
      ENVIRONMENT: "production",
    } as unknown as Env;
    const stats = await loadStatsSummary(env, { since: SINCE, until: UNTIL });
    expect(stats.revenue).toBe(155);
    expect(stats.payout).toBe(144);
    expect(stats.profit).toBe(105);
    expect(stats.unconvertedCount).toBe(0);
    expect(stats.fxComplete).toBe(true);

    // 4) I1 reconciliation
    const recon = await runDailyReconciliation(
      {
        DB: db,
        ANALYTICS_SQL: mockAnalyticsSql(0, 0, 0) as any,
        DOMAIN_CONFIG_CACHE: mockRuntimeKv("USD") as any,
        ENVIRONMENT: "production",
      },
      { nowMs: Date.parse("2026-11-15T04:17:00.000Z"), days: 1 },
    );
    expect(recon.i1.pass).toBe(true);
    expect(recon.i1.ledgerRevenue).toBe(155);
    expect(recon.i1.reportRevenue).toBe(155);
  });

  it("flags missing FX (EUR with revenue_account=NULL) as unconvertedCount=1, fxComplete=false, safeForAutoOptimize=false", async () => {
    const db = await createTestD1();
    dbs.push(db);
    db.raw
      .prepare(
        `INSERT INTO conversions (
           conversion_id, click_id, campaign_id, status, conversion_type,
           revenue, payout, currency, account_currency, revenue_account, payout_account, created_at
         ) VALUES
         ('c-usd', 'k-1', '10', 'approved', 'sale', 100, 100, 'USD', 'USD', 100, 100, '2026-11-14T06:00:00.000Z'),
         ('c-eur-missing-fx', 'k-2', '10', 'approved', 'sale', 50, 50, 'EUR', 'USD', NULL, NULL, '2026-11-14T07:00:00.000Z')`,
      )
      .run();

    const env = {
      DB: db,
      ANALYTICS_SQL: mockAnalyticsSql(100, 80, 50),
      DOMAIN_CONFIG_CACHE: mockRuntimeKv("USD"),
      ENVIRONMENT: "production",
    } as unknown as Env;
    const stats = await loadStatsSummary(env, { since: SINCE, until: UNTIL });
    expect(stats.unconvertedCount).toBe(1);
    expect(stats.fxComplete).toBe(false);

    const quality = evaluateProfitDataQuality({
      unconvertedCount: stats.unconvertedCount,
      mappedSpend: 50,
      unmappedSpend: 0,
      windowEndIso: UNTIL,
      nowIso: "2026-11-17T00:00:00.000Z",
      maturityLagHours: 24,
    });
    expect(quality.fxComplete).toBe(false);
    expect(quality.unconvertedCount).toBe(1);
    expect(quality.safeForAutoOptimize).toBe(false);
    expect(quality.blockReasons).toContain("fx_incomplete");
  });

  it("counts unconverted when account_currency column is NULL and currency differs from runtime accountCurrency", async () => {
    const db = await createTestD1();
    dbs.push(db);
    db.raw
      .prepare(
        `INSERT INTO conversions (
           conversion_id, click_id, campaign_id, status, conversion_type,
           revenue, payout, currency, account_currency, revenue_account, payout_account, created_at
         ) VALUES
         ('c-gbp-legacy', 'k-3', '10', 'approved', 'sale', 80, 80, 'GBP', NULL, NULL, NULL, '2026-11-14T08:00:00.000Z')`,
      )
      .run();

    const row = db.raw.prepare(conversionsSummarySql(DEFAULT_TYPES, true, "USD")).get(SINCE, UNTIL) as Record<
      string,
      number
    >;
    expect(row.unconverted_count).toBe(1);

    // Same currency as accountCurrency with NULL account_currency/revenue_account is NOT unconverted
    const rowGbp = db.raw.prepare(conversionsSummarySql(DEFAULT_TYPES, true, "GBP")).get(SINCE, UNTIL) as Record<
      string,
      number
    >;
    expect(rowGbp.unconverted_count).toBe(0);
  });

  it("supports negative clawback amounts in revenue_account without clamping", async () => {
    const db = await createTestD1();
    dbs.push(db);
    db.raw
      .prepare(
        `INSERT INTO conversions (
           conversion_id, click_id, campaign_id, status, conversion_type,
           revenue, payout, currency, account_currency, revenue_account, payout_account, created_at
         ) VALUES
         ('c-sale', 'k-1', '10', 'approved', 'sale', 100, 100, 'EUR', 'USD', 110, 110, '2026-11-14T06:00:00.000Z'),
         ('c-claw', 'k-2', '10', 'approved', 'sale', -20, -20, 'EUR', 'USD', -22, -22, '2026-11-14T07:00:00.000Z')`,
      )
      .run();

    const row = db.raw.prepare(conversionsSummarySql(DEFAULT_TYPES, true, "USD")).get(SINCE, UNTIL) as Record<
      string,
      number
    >;
    expect(row.revenue).toBe(88);
    expect(row.payout).toBe(88);
    expect(row.unconverted_count).toBe(0);
  });

  it("CAPI loadConversionsForDispatch uses COALESCE(c.revenue_account, c.revenue)", async () => {
    const db = await createTestD1();
    dbs.push(db);
    db.raw
      .prepare(
        `INSERT INTO conversions (
           conversion_id, click_id, campaign_id, offer_id, status, conversion_type,
           revenue, payout, currency, account_currency, revenue_account, payout_account, created_at
         ) VALUES
         ('c-capi-eur', 'clk-eur', '10', '20', 'approved', 'sale', 50, 50, 'EUR', 'USD', 55.5, 55.5, '2026-11-14T09:00:00.000Z'),
         ('c-capi-fallback', 'clk-fb', '10', '20', 'approved', 'sale', 30, 30, 'USD', 'USD', NULL, NULL, '2026-11-14T09:01:00.000Z')`,
      )
      .run();

    const events = await loadConversionsForDispatch(db, "2026-11-14T00:00:00.000Z", 25);
    expect(events).toHaveLength(2);
    expect(events.find((e) => e.conversionId === "c-capi-eur")?.revenue).toBe(55.5);
    expect(events.find((e) => e.conversionId === "c-capi-fallback")?.revenue).toBe(30);
  });

  it("conversionsSummarySql returns unconverted_count=0 (not NULL) on an empty conversions table", async () => {
    const db = await createTestD1();
    dbs.push(db);
    const row = db.raw.prepare(conversionsSummarySql(DEFAULT_TYPES, true, "USD")).get(SINCE, UNTIL) as Record<
      string,
      number | null
    >;
    expect(row.unconverted_count).toBe(0);
  });

  it("loadStatsSummary fallback path (without DOMAIN_CONFIG_CACHE) infers unconvertedCount from non-USD currencyRows and sanitizes accountCurrency", async () => {
    const db = await createTestD1();
    dbs.push(db);
    db.raw
      .prepare(
        `INSERT INTO conversions (
           conversion_id, click_id, campaign_id, status, conversion_type,
           revenue, payout, currency, account_currency, revenue_account, payout_account, created_at
         ) VALUES
         ('c-usd-fb', 'k-1', '10', 'approved', 'sale', 100, 100, 'USD', NULL, NULL, NULL, '2026-11-14T06:00:00.000Z'),
         ('c-eur-fb', 'k-2', '10', 'approved', 'sale', 50, 50, 'EUR', NULL, NULL, NULL, '2026-11-14T07:00:00.000Z')`,
      )
      .run();

    const env = {
      DB: db,
      ANALYTICS_SQL: mockAnalyticsSql(100, 80, 50),
      ENVIRONMENT: "production",
    } as unknown as Env;
    const stats = await loadStatsSummary(env, { since: SINCE, until: UNTIL });
    expect(stats.unconvertedCount).toBe(1);
    expect(stats.fxComplete).toBe(false);

    // Invalid accountCurrency falls back to USD just like conversionsSummarySql
    const statsInvalidAcct = await loadStatsSummary(
      env,
      { since: SINCE, until: UNTIL },
      { accountCurrency: "INVALID_CURRENCY" },
    );
    expect(statsInvalidAcct.unconvertedCount).toBe(1);
    expect(statsInvalidAcct.fxComplete).toBe(false);
  });
});
