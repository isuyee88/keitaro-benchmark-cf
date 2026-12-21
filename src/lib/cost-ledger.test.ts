// cost-ledger.test.ts —— #135 成本回写账本存储（幂等 + overlay 不重复累加，TDD）。
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { resolveCostWriteback, type ClickCostInput, type CostWritebackRequest } from "./cost-writeback";
import { COST_MODELS, type ClickCostBasis } from "./cost-model";
import { applyCostCorrections, withDerivedMetrics } from "./report-metrics";
import {
  costLedgerTableForModel,
  insertCostLedgerRow,
  getCostLedgerByFingerprint,
  listCostLedgers,
  loadLedgerOverlay,
  costScopeEntityId,
  MAX_COST_LEDGER_CORRECTIONS,
  toCostLedgerRow,
} from "./cost-ledger";

let db: Awaited<ReturnType<typeof import("./testing/sqlite-d1").createTestD1>>;

beforeEach(async () => {
  const { createTestD1 } = await import("./testing/sqlite-d1");
  db = await createTestD1();
});
afterEach(() => db.close());

const basis: ClickCostBasis = { model: "cpc", staticCost: 1, costAuto: false };

const clicks: ClickCostInput[] = [
  { clickId: "c1", isBot: false, originalCost: 0.5, key: "src-A" },
  { clickId: "c2", isBot: true, originalCost: 2, key: "src-A" },
  { clickId: "c3", isBot: false, originalCost: 0, key: "src-B" },
];

const req: CostWritebackRequest = {
  fromISO: "2026-11-01T00:00:00Z",
  untilISO: "2026-11-02T00:00:00Z",
  filters: { sourceId: "src-A" },
  basis,
  source: "static",
  operator: "admin",
};

describe("#135 成本账本存储", () => {
  it("写入后可回读；字段含 who/when/basis/corrections/filters", async () => {
    const resolution = resolveCostWriteback(clicks, req);
    const row = toCostLedgerRow(resolution, { skipBotCost: true });
    const { inserted } = await insertCostLedgerRow(db, row);
    expect(inserted).toBe(true);
    const got = await getCostLedgerByFingerprint(db, resolution.fingerprint);
    expect(got).not.toBeNull();
    expect(got!.operator).toBe("admin");
    expect(got!.source).toBe("static");
    expect(got!.periodFrom).toBe("2026-11-01T00:00:00Z");
    expect(got!.skipBotCost).toBe(true);
    expect(got!.correctionsJson).toContain("c2"); // per-click serialized
    expect(got!.aggregatedJson).toContain("src-A"); // overlay source
    expect(got!.auditLogFingerprint).toBe(resolution.fingerprint);
  });

  it("幂等：同 basis_fingerprint 重复写入不再新增行", async () => {
    const resolution = resolveCostWriteback(clicks, req);
    const row = toCostLedgerRow(resolution, { skipBotCost: true });
    expect((await insertCostLedgerRow(db, row)).inserted).toBe(true);
    expect((await insertCostLedgerRow(db, row)).inserted).toBe(false);
    expect((await listCostLedgers(db, {})).length).toBe(1);
  });

  it("entity_id 对同 scope 恒同、对异 scope 不同（文档化检索键，非幂等契约）", () => {
    const a = costScopeEntityId("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", { sourceId: "src-A" });
    const b = costScopeEntityId("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", { sourceId: "src-A" });
    const c = costScopeEntityId("2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z", { sourceId: "src-A" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

// #1193 F11：0054 的 CHECK 只允许 cpc/cpm/cpa/fixed，cpv 无法写入 —— 新增 v2 表承载 CPV，
// 读路径 UNION 两表；这里把「每个 COST_MODELS 值都能写一次账本并回读」钉成回归。
describe("#1193 F11：CPV 与全成本模型账本", () => {
  const models = COST_MODELS;

  it.each(models)("成本模型 %s 可写账本并回读（cpv 写 v2，其余写 0054 原表）", async (model) => {
    const resolution = resolveCostWriteback(clicks, {
      ...req,
      basis: { model, staticCost: 1, costAuto: false },
    });
    const row = toCostLedgerRow(resolution, {});
    expect((await insertCostLedgerRow(db, row)).inserted).toBe(true);
    expect(costLedgerTableForModel(model)).toBe(model === "cpv" ? "cost_writeback_ledger_v2" : "cost_writeback_ledger");
    const got = await getCostLedgerByFingerprint(db, resolution.fingerprint);
    expect(got?.basisModel).toBe(model);
  });

  it("cpv 账本写入 v2，绝不落到 0054 原表（CHECK 会被触发）", async () => {
    const resolution = resolveCostWriteback(clicks, { ...req, basis: { model: "cpv", staticCost: 0.01 } });
    const row = toCostLedgerRow(resolution, {});
    await insertCostLedgerRow(db, row);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger_v2").first()).n).toBe(1);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger").first()).n).toBe(0);
    // 0054 原表的 CHECK 仍然有效（直接越权写入必须被 SQLite 拒绝，证明分流是必要的）。
    expect(() =>
      db.raw.exec(`INSERT INTO cost_writeback_ledger(
        basis_fingerprint,entity_id,period_from,operator,source,basis_model,clicks_count,
        total_original,total_corrected,excluded_bots_count,explicit_applied_count,
        corrections_json,aggregated_json,audit_log_fingerprint
      ) VALUES ('legacy-cpv','scope','2026-11-01T00:00:00Z','admin','static','cpv',1,0,0,0,0,'[]','[]','audit')`),
    ).toThrow();
  });

  it("读路径 UNION：旧表与 v2 行同时可读，overlay 合并两表", async () => {
    const legacy = resolveCostWriteback(clicks, { ...req, skipBotCost: true });
    await insertCostLedgerRow(db, toCostLedgerRow(legacy, {})); // cpc → 0054
    const cpv = resolveCostWriteback([{ clickId: "c9", isBot: false, originalCost: 0, key: "src-CPV" }], {
      ...req,
      untilISO: "2026-11-03T00:00:00Z",
      basis: { model: "cpv", staticCost: 0.02 },
    });
    await insertCostLedgerRow(db, toCostLedgerRow(cpv, {})); // cpv → v2
    expect((await listCostLedgers(db, {})).length).toBe(2);
    const overlay = await loadLedgerOverlay(db, { fromISO: "2026-11-01T00:00:00Z" });
    expect(overlay["src-A"]).toBe(1);
    expect(overlay["src-CPV"]).toBe(0.02);
  });

  it("同指纹幂等跨表一致：重复写 cpv 不新增行", async () => {
    const resolution = resolveCostWriteback(clicks, { ...req, basis: { model: "cpv", staticCost: 0.01 } });
    const row = toCostLedgerRow(resolution, {});
    expect((await insertCostLedgerRow(db, row)).inserted).toBe(true);
    expect((await insertCostLedgerRow(db, row)).inserted).toBe(false);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger_v2").first()).n).toBe(1);
  });
});

describe("#135 overlay：报表侧应用一次、不重复累加", () => {
  it("aggregated_json → key→costCorrected；最新 run 每 key 只取一次", async () => {
    const resA = resolveCostWriteback(clicks, { ...req, skipBotCost: true });
    await insertCostLedgerRow(db, toCostLedgerRow(resA, {}));
    const overlay = await loadLedgerOverlay(db, { fromISO: "2026-11-01T00:00:00Z" });
    // src-A: 2 clicks → costCorrected 1 (bot excluded sets c2→0, c1→1),  src-B →1
    expect(overlay["src-A"]).toBe(1);
    expect(overlay["src-B"]).toBe(1);
    // 重跑 overlay 结果恒同（不累加）
    const again = await loadLedgerOverlay(db, { fromISO: "2026-11-01T00:00:00Z" });
    expect(again).toEqual(overlay);
  });

  it("两 run 不同的 key 集合 → 合并取各自值；同 key 后 run 覆盖先 run（应用一次）", async () => {
    const a = resolveCostWriteback(clicks, { ...req, skipBotCost: true });
    await insertCostLedgerRow(db, toCostLedgerRow(a, {})); // keys src-A, src-B
    const req2: CostWritebackRequest = { ...req, source: "explicit", explicitCost: 9 };
    const b = resolveCostWriteback([{ clickId: "c4", isBot: false, originalCost: 0, key: "src-C" }], req2);
    await insertCostLedgerRow(db, toCostLedgerRow(b, {})); // latest, key src-C
    const overlay = await loadLedgerOverlay(db, { fromISO: "2026-11-01T00:00:00Z" });
    expect(overlay["src-A"]).toBe(1);
    expect(overlay["src-B"]).toBe(1);
    expect(overlay["src-C"]).toBe(9);
  });

  it("overlay 生效：账本修正成本绝对覆盖报表行，profit/cpc/roi 按修正推导且不重复累加", async () => {
    // 种子：src-A 修正成本 = 每击 5 的 run；src-A 有 2 击 → 聚合修正总成本 10。
    const resA = resolveCostWriteback(clicks, { ...req, source: "explicit", explicitCost: 5 });
    await insertCostLedgerRow(db, toCostLedgerRow(resA, {}));
    const overlay = await loadLedgerOverlay(db, { fromISO: "2026-11-01T00:00:00Z" });
    expect(overlay["src-A"]).toBe(10); // 2 击 × 5

    // 报表行与账本同口径（src-A 覆盖 2 击）
    const rows = [
      { clicks: 2, cost: 50, sourceId: "src-A", revenue: 30, conversions: 2, payout: 8 },
      { clicks: 1, cost: 0, sourceId: "src-Z", revenue: 0, conversions: 0, payout: 0 },
    ];
    const corrected = applyCostCorrections(rows, overlay, (r: any) => r.sourceId);
    // src-A：绝对覆盖 50→10（非 50+10）；src-Z 未命中原样
    expect(corrected[0]).toMatchObject({ sourceId: "src-A", cost: 10, costAdjusted: true });
    expect(corrected[1]).toMatchObject({ sourceId: "src-Z", cost: 0, costAdjusted: false });

    const out = withDerivedMetrics(corrected[0] as any);
    expect(out.cost).toBe(10);
    expect(out.costAdjusted).toBe(true);
    expect(out.profit).toBe(20); // 30 - 10
    expect(out.cpc).toBeCloseTo(5); // 10/2
    expect(out.roi).toBeCloseTo(2); // 20/10

    // 重复应用（重读 overlay + 再 apply）→ 已修正行仍 10，不累加成 20
    const again = await loadLedgerOverlay(db, { fromISO: "2026-11-01T00:00:00Z" });
    const recorrected = applyCostCorrections(corrected, again, (r: any) => r.sourceId);
    expect(recorrected[0]).toMatchObject({ cost: 10, costAdjusted: true });
  });
});

describe("#1193 F8：corrections_json 有界截断（保留全量汇总）", () => {
  it("超过 100 条明细时仅保存前 100 条样本，clicksCount/totalCorrected/aggregatedJson 仍为全量口径", () => {
    const manyClicks: ClickCostInput[] = Array.from({ length: MAX_COST_LEDGER_CORRECTIONS + 25 }, (_, i) => ({
      clickId: `c-${i}`,
      isBot: false,
      originalCost: 0,
      key: "src-BIG",
    }));
    const resolution = resolveCostWriteback(manyClicks, {
      ...req,
      basis: { model: "cpc", staticCost: 1, costAuto: false },
    });
    const row = toCostLedgerRow(resolution, {});
    const parsedCorrections = JSON.parse(row.correctionsJson) as unknown[];
    const parsedAggregated = JSON.parse(row.aggregatedJson) as Array<{
      key: string;
      clicks: number;
      rowCount: number;
      costOriginal: number;
      costCorrected: number;
    }>;
    expect(parsedCorrections.length).toBe(MAX_COST_LEDGER_CORRECTIONS);
    expect(row.clicksCount).toBe(MAX_COST_LEDGER_CORRECTIONS + 25);
    expect(row.totalCorrected).toBe(MAX_COST_LEDGER_CORRECTIONS + 25);
    expect(parsedAggregated).toEqual([
      {
        key: "src-BIG",
        clicks: MAX_COST_LEDGER_CORRECTIONS + 25,
        rowCount: MAX_COST_LEDGER_CORRECTIONS + 25,
        costOriginal: 0,
        costCorrected: MAX_COST_LEDGER_CORRECTIONS + 25,
      },
    ]);
  });
});
