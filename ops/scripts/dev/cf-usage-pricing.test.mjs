import assert from "node:assert/strict";
import test from "node:test";
import {
  CLASSIFICATION,
  PRICES,
  budgetGuardrail,
  costBreakdown,
  projectMonthly,
  projectTiers,
  unitCosts,
} from "./cf-usage-pricing.mjs";

const zero = {
  days: 30,
  workerRequests: 0,
  workerCpuMs: 0,
  doRequests: 0,
  doRowsRead: 0,
  doRowsWritten: 0,
  kvReads: 0,
  kvWrites: 0,
  d1RowsRead: 0,
  d1RowsWritten: 0,
  logsEvents: 0,
  aeWrites: 0,
  clicks: 0,
};

test("price table pins the official Workers Paid unit prices and monthly inclusions", () => {
  assert.deepEqual(PRICES.workerRequests, { usdPerMillion: 0.3, includedPerMonth: 10e6 });
  assert.deepEqual(PRICES.workerCpuMs, { usdPerMillion: 0.02, includedPerMonth: 30e6 });
  assert.deepEqual(PRICES.doRequests, { usdPerMillion: 0.15, includedPerMonth: 1e6 });
  assert.deepEqual(PRICES.doRowsWritten, { usdPerMillion: 1, includedPerMonth: 50e6 });
  assert.deepEqual(PRICES.kvReads, { usdPerMillion: 0.5, includedPerMonth: 10e6 });
  assert.deepEqual(PRICES.kvWrites, { usdPerMillion: 5, includedPerMonth: 1e6 });
  assert.deepEqual(PRICES.d1RowsRead, { usdPerMillion: 0.001, includedPerMonth: 25e9 });
  assert.deepEqual(PRICES.d1RowsWritten, { usdPerMillion: 1, includedPerMonth: 50e6 });
  assert.deepEqual(PRICES.logsEvents, { usdPerMillion: 0.6, includedPerMonth: 20e6 });
  assert.deepEqual(PRICES.aeWrites, { usdPerMillion: 0.25, includedPerMonth: 10e6 });
});

test("charges only usage above monthly inclusions, prorated by days", () => {
  const u = {
    ...zero,
    workerRequests: 20e6,
    workerCpuMs: 30e6,
    doRequests: 1e6,
    doRowsWritten: 60e6,
    kvWrites: 2e6,
    logsEvents: 40e6,
    clicks: 20e6,
  };
  const r = unitCosts(u);
  assert.equal(r.monthlyUsd.workerRequests, 3.0);
  assert.equal(r.monthlyUsd.doRowsWritten, 10.0);
  assert.equal(r.monthlyUsd.kvWrites, 5.0);
  assert.equal(r.monthlyUsd.logsEvents, 12.0);
  assert.equal(r.monthlyUsd.workerCpuMs, 0);
  assert.equal(r.monthlyUsd.doRequests, 0);
});

test("inclusions are prorated for windows shorter than a month", () => {
  // 15-day window: half of the 10M request inclusion is available.
  const r = unitCosts({ ...zero, days: 15, workerRequests: 10e6 });
  assert.equal(r.monthlyUsd.workerRequests, 1.5);
});

test("perMillionClicks uses marginal unit prices without inclusions", () => {
  const u = {
    ...zero,
    workerRequests: 1e6,
    workerCpuMs: 5e6,
    doRequests: 4e6,
    doRowsWritten: 8e6,
    logsEvents: 2e6,
    aeWrites: 1e6,
    clicks: 1e6,
  };
  // 0.30 + 0.10 + 0.60 + 8.00 + 1.20 + 0.25
  assert.equal(Math.round(unitCosts(u).perMillionClicksUsd * 100) / 100, 10.45);
});

test("missing metrics are reported, cost as zero, and never fabricated", () => {
  const r = unitCosts({ ...zero, doRowsWritten: null, clicks: 1e6, workerRequests: 1e6 });
  assert.deepEqual(r.missing, ["doRowsWritten"]);
  assert.equal(r.monthlyUsd.doRowsWritten, null);
});

test("perMillionClicks is null when no clicks were observed", () => {
  assert.equal(unitCosts({ ...zero, workerRequests: 5 }).perMillionClicksUsd, null);
});

test("costBreakdown splits billable cost into fixed vs variable and sorts by amount", () => {
  const u = {
    ...zero,
    workerRequests: 20e6, // 3.0 billed, mixed fixedRatio 0.1 -> fixed 0.30 / variable 2.70
    workerCpuMs: 30e6, // 0
    doRequests: 1e6, // 0
    doRowsWritten: 60e6, // 10.0, variable
    kvWrites: 2e6, // 5.0, mixed fixedRatio 0.05 -> fixed 0.25 / variable 4.75
    logsEvents: 40e6, // 12.0, mixed fixedRatio 0.3 -> fixed 3.60 / variable 8.40
    clicks: 20e6,
  };
  const r = costBreakdown(u);
  assert.deepEqual(r.buckets, {
    fixed: 4.15, // 0.30 + 0.25 + 3.60
    variable: 25.85, // 2.70 + 10.0 + 4.75 + 8.40
    unclassified: 0,
    fixedShare: 14, // round(4.15 / 30 * 100)
    variableShare: 86,
  });
  // perMetric must be sorted by amount (monthlyUsd) descending, NOT by row count.
  // (zero-cost metrics from the fixture trail at the tail; assert the billed ones' order.)
  assert.deepEqual(
    r.perMetric.slice(0, 6).map((x) => x.metric),
    ["logsEvents", "doRowsWritten", "kvWrites", "workerRequests", "workerCpuMs", "doRequests"],
  );
  for (let i = 1; i < r.perMetric.length; i += 1) {
    assert.ok(r.perMetric[i - 1].monthlyUsd >= r.perMetric[i].monthlyUsd, "perMetric not sorted by amount");
  }
  assert.equal(r.perMetric[0].monthlyUsd, 12.0);
  assert.equal(r.perMetric[0].bucket, "mixed");
  assert.equal(r.perMetric[0].fixedUsd, 3.6);
});

test("pure variable metrics carry no fixed cost", () => {
  const u = { ...zero, doRowsWritten: 60e6, doRequests: 5e6, clicks: 1e6 };
  const r = costBreakdown(u);
  assert.equal(r.buckets.variable, 10.6); // (60e6-50e6)@$1/M + (5e6-1e6)@$0.15/M
  assert.equal(r.buckets.fixed, 0);
  assert.equal(r.buckets.fixedShare, 0);
  assert.equal(r.buckets.variableShare, 100);
});

test("CLASSIFICATION annotates every priced metric so the split is auditable", () => {
  for (const metric of Object.keys(PRICES)) {
    assert.ok(CLASSIFICATION[metric], `metric ${metric} missing from CLASSIFICATION`);
    const b = CLASSIFICATION[metric].bucket;
    assert.ok(["fixed", "variable", "mixed"].includes(b), `bad bucket for ${metric}`);
  }
});

test("projectTiers holds the fixed share flat while scaling the variable share per click", () => {
  // 30-day baseline, 10M clicks: workerRequests 120M -> fixed 10% = 12M (> 10M inclusion),
  // variable 90% = 108M -> 10.8M at the 1M tier and 108M at the 10M tier.
  const u = { ...zero, clicks: 10e6, workerRequests: 120e6 };
  const p = projectTiers(u);
  assert.deepEqual(
    p.tiers.map((t) => t.clicksPerMonth),
    [1e6, 10e6, 100e6],
  );
  assert.deepEqual(
    p.tiers.map((t) => t.fixedUsd),
    [0.6, 0.6, 0.6],
  );
  assert.deepEqual(
    p.tiers.map((t) => t.variableUsd),
    [3.24, 32.4, 324],
  );
  assert.deepEqual(
    p.tiers.map((t) => t.totalUsd),
    [3.84, 33, 324.6],
  );
  assert.equal(p.fixedUsdPerMonth, 0.6);
  assert.equal(p.variableUsdPerMillionClicks, 3.24);
  // Fixed usage alone already exceeds the 10M request inclusion, so billing starts at 0 clicks.
  assert.deepEqual(p.firstExhaustedInclusion, {
    metric: "workerRequests",
    includedPerMonth: 10e6,
    fixedUnitsPerMonth: 12e6,
    variableUnitsPerClick: 10.8,
    atClicksPerMonth: 0,
  });
  for (const tier of p.tiers) {
    assert.equal(tier.totalUsd, Math.round((tier.fixedUsd + tier.variableUsd) * 100) / 100);
  }
});

test("projectTiers applies each monthly inclusion per tier and reports the first breakpoint", () => {
  // Pure variable metric with a 50M monthly inclusion and 60 rows written per click.
  const u = { ...zero, clicks: 1e6, doRowsWritten: 60e6 };
  const p = projectTiers(u);
  assert.deepEqual(
    p.tiers.map((t) => t.fixedUsd),
    [0, 0, 0],
  );
  assert.deepEqual(
    p.tiers.map((t) => t.variableUsd),
    [10, 550, 5950],
  );
  assert.deepEqual(
    p.tiers.map((t) => t.totalUsd),
    [10, 550, 5950],
  );
  assert.equal(p.variableUsdPerMillionClicks, 60);
  // 60M/1M = 60 rows per click; 50M inclusion breaks at click 833,334 (floor(50M / 60) + 1).
  assert.deepEqual(p.firstExhaustedInclusion, {
    metric: "doRowsWritten",
    includedPerMonth: 50e6,
    fixedUnitsPerMonth: 0,
    variableUnitsPerClick: 60,
    atClicksPerMonth: 833334,
  });
  assert.deepEqual(
    p.inclusionBreakpoints.map((b) => b.metric),
    ["doRowsWritten"],
  );
  // The first tier already bills 10M rows; the 10M tier bills 550M rows.
  assert.equal(p.tiers[0].perMetric.find((m) => m.metric === "doRowsWritten").totalUsd, 10);
  assert.deepEqual(p.missing, []);
});

test("projectTiers reports missing metrics, never fabricates them, and labels fixedRatio as estimates", () => {
  const u = { ...zero, clicks: 1e6, workerRequests: 20e6, logsEvents: null };
  const p = projectTiers(u);
  assert.deepEqual(p.missing, ["logsEvents"]);
  assert.equal(p.tiers[0].totalUsd, 3.0); // (20M - 10M) @ $0.30/M
  assert.ok(!p.tiers[0].perMetric.some((m) => m.metric === "logsEvents"));
  assert.ok(p.assumptions.some((a) => a.includes("fixedRatio") && a.includes("估算")));
  assert.ok(p.assumptions.some((a) => a.includes("logsEvents")));
});

test("projectTiers without baseline clicks holds all usage flat instead of inventing per-click rates", () => {
  const p = projectTiers({ ...zero, clicks: 0, workerRequests: 20e6, doRowsWritten: 60e6 });
  assert.equal(p.variableUsdPerMillionClicks, null);
  assert.deepEqual(
    p.tiers.map((t) => t.variableUsd),
    [0, 0, 0],
  );
  // 10M worker requests @ $0.30/M + 10M DO rows written @ $1/M, flat across tiers.
  assert.deepEqual(
    p.tiers.map((t) => t.fixedUsd),
    [13, 13, 13],
  );
  assert.ok(p.assumptions.some((a) => a.includes("clicks")));
});

test("budgetGuardrail flags the first tier above the budget without blocking by default", () => {
  const p = projectTiers({ ...zero, clicks: 1e6, workerRequests: 20e6 }); // 3 / 51.6 / 537.6
  const over = budgetGuardrail(p, 100);
  assert.equal(over.configured, true);
  assert.equal(over.exceeded, true);
  assert.equal(over.firstExceededTier, 100e6);
  assert.deepEqual(over.tiers, [
    { clicksPerMonth: 1e6, totalUsd: 3, overByUsd: 0 },
    { clicksPerMonth: 10e6, totalUsd: 51.6, overByUsd: 0 },
    { clicksPerMonth: 100e6, totalUsd: 537.6, overByUsd: 437.6 },
  ]);
  assert.equal(budgetGuardrail(p, 1000).exceeded, false);
  assert.equal(budgetGuardrail(p, 1000).firstExceededTier, null);
  assert.deepEqual(budgetGuardrail(p, null), {
    configured: false,
    budgetUsd: null,
    exceeded: false,
    firstExceededTier: null,
    tiers: [],
  });
});

test("projectMonthly scales the baseline by an arbitrary multiplier (D11 F10)", () => {
  const p = projectMonthly({ ...zero, clicks: 1e6, doRowsWritten: 60e6 }, 2);
  assert.equal(p.tiers.length, 1);
  assert.equal(p.tiers[0].clicksPerMonth, 2e6);
  assert.equal(p.tiers[0].variableUsd, 70); // (120M - 50M) @ $1/M
  assert.equal(p.tiers[0].totalUsd, 70);
  assert.equal(p.firstExhaustedInclusion.metric, "doRowsWritten");
});
