// cost-ledger.test.ts —— #135 成本回写账本存储（幂等 + overlay 不重复累加，TDD）。
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { resolveCostWriteback, type ClickCostInput, type CostWritebackRequest } from "./cost-writeback";
import type { ClickCostBasis } from "./cost-model";
import { applyCostCorrections, withDerivedMetrics } from "./report-metrics";
import {
  insertCostLedgerRow,
  getCostLedgerByFingerprint,
  listCostLedgers,
  loadLedgerOverlay,
  costScopeEntityId,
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
