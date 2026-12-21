// cost-writeback.test.ts —— #135 按时间段/维度成本回写 API（幂等 + 审计，TDD）。
// 语义：同 scope 同配置重复执行 → 结果一致、不重复累加、审计不重复落痕。
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { costWritebackFingerprint, type ClickCostBasis } from "./cost-model";
import {
  resolveCostWriteback,
  applyCostWriteback,
  type ClickCostInput,
  type CostWritebackRequest,
} from "./cost-writeback";

const basis: ClickCostBasis = { model: "cpc", staticCost: 1, costAuto: false };

const clicks = (over: Partial<ClickCostInput>[] = []): ClickCostInput[] => [
  { clickId: "c1", isBot: false, originalCost: 0.5, key: "src-A", ...over[0] },
  { clickId: "c2", isBot: true, originalCost: 2, key: "src-A", ...over[1] },
  { clickId: "c3", isBot: false, originalCost: 0, key: "src-B", ...over[2] },
];

const req = (over: Partial<CostWritebackRequest> = {}): CostWritebackRequest => ({
  fromISO: "2026-11-01T00:00:00Z",
  untilISO: "2026-11-02T00:00:00Z",
  filters: { sourceId: "src-A" },
  basis,
  source: "static",
  operator: "admin",
  ...over,
});

describe("#135 resolveCostWriteback：确定性 + 唯一点击成本", () => {
  it("同输入 → 逐点击修正成本恒同（幂等、非累加）", () => {
    const a = resolveCostWriteback(clicks(), req());
    const b = resolveCostWriteback(clicks(), req());
    expect(a.corrections).toEqual(b.corrections);
    expect(a.fingerprint).toBe(b.fingerprint);
    for (const c of a.corrections) {
      expect(typeof c.cost).toBe("number");
      expect(Number.isFinite(c.cost)).toBe(true);
    }
  });

  it("skipBotCost=on → 已判定 Bot 的点击成本=0；非 Bot 按主口径", () => {
    const out = resolveCostWriteback(clicks(), req({ skipBotCost: true }));
    const byId = new Map(out.corrections.map((c) => [c.clickId, c.cost]));
    expect(byId.get("c1")).toBe(1); // cpc static 1
    expect(byId.get("c2")).toBe(0); // bot
    expect(byId.get("c3")).toBe(1);
  });

  it("显式覆写：整 scope 设为确定每击成本，压过 auto/静态/bot 排除", () => {
    const out = resolveCostWriteback(clicks(), req({ source: "explicit", explicitCost: 0.75, skipBotCost: true }));
    for (const c of out.corrections) expect(c.cost).toBe(0.75);
  });

  it("按维度key聚合：原始 vs 修正分别统计，不重复累加", () => {
    const out = resolveCostWriteback(clicks(), req({ skipBotCost: true }));
    expect(out.aggregated).toEqual([
      { key: "src-A", clicks: 2, rowCount: 2, costOriginal: 2.5, costCorrected: 1 },
      { key: "src-B", clicks: 1, rowCount: 1, costOriginal: 0, costCorrected: 1 },
    ]);
  });
});

describe("#1193 平台账单成本（billedCost）与数据摘要指纹", () => {
  const billed = (): ClickCostInput[] => [
    { clickId: "p1", isBot: false, originalCost: 0, key: "7", billedCost: 180, clicks: 6_000 },
    { clickId: "p2", isBot: false, originalCost: 0, key: "7", billedCost: 120, clicks: 4_000 },
  ];

  it("billedCost 逐条覆盖口径推导：costCorrected 取真实行 spend，聚合与 totalCorrected 同源", () => {
    // 若还按 explicitCost × 行数推导，这里会得到 0.03*2=0.06，与平台 300 相矛盾。
    const out = resolveCostWriteback(billed(), req({ source: "explicit", explicitCost: 0.03 }));
    expect(out.corrections.map((c) => c.cost)).toEqual([180, 120]);
    expect(out.corrections.every((c) => c.billed === true)).toBe(true);
    expect(out.aggregated).toEqual([{ key: "7", clicks: 10_000, rowCount: 2, costOriginal: 0, costCorrected: 300 }]);
    expect(out.aggregated.reduce((s, g) => s + g.clicks, 0)).toBe(out.totalClicks);
    expect(out.aggregated.reduce((s, g) => s + g.costCorrected, 0)).toBe(out.totalCorrected);
    expect(out.totalCorrected).toBe(300);
    // 平台真实点击数随条目携带（账本 clicks_count 不回退成"条目数"）。
    expect(out.totalClicks).toBe(10_000);
  });

  it("billedCost 缺省时行为不变（人工逐点击回写仍按口径推导）", () => {
    const out = resolveCostWriteback(clicks(), req({ source: "explicit", explicitCost: 0.75 }));
    for (const c of out.corrections) {
      expect(c.cost).toBe(0.75);
      expect(c.billed).toBeUndefined();
    }
    expect(out.totalClicks).toBe(3);
  });

  it("fingerprintSalt 参与指纹：同一窗口平台金额变化 → 新指纹（否则幂等会保留旧金额）", () => {
    const base = req({ source: "explicit" });
    const a = costWritebackFingerprint({ ...base, fingerprintSalt: "spend:180" });
    const b = costWritebackFingerprint({ ...base, fingerprintSalt: "spend:240" });
    const c = costWritebackFingerprint({ ...base, fingerprintSalt: "spend:180" });
    expect(a).not.toBe(b);
    expect(a).toBe(c);
    // 不带 salt 的历史口径指纹保持稳定（向后兼容）。
    expect(costWritebackFingerprint(base)).toBe(costWritebackFingerprint(req({ source: "explicit" })));
  });
});

describe("#135 applyCostWriteback：幂等 + 审计去重", () => {
  let db: Awaited<ReturnType<typeof import("./testing/sqlite-d1").createTestD1>>;

  beforeEach(async () => {
    const { createTestD1 } = await import("./testing/sqlite-d1");
    db = await createTestD1();
  });
  afterEach(() => db.close());

  const auditRows = async () =>
    (await db.prepare("SELECT entity_id AS fp FROM admin_logs WHERE category='cost_writeback'").all()).results;

  it("首次执行落审计 1 行；同 scope 重复执行不新增（幂等）", async () => {
    const r1 = await applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true });
    expect(r1.auditInserted).toBe(1);
    const r2 = await applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true });
    expect(r2.auditInserted).toBe(0); // 去重
    const rows = await auditRows();
    expect(rows.filter((r: { fp?: unknown }) => r.fp === r1.fingerprint).length).toBe(1);
    expect(r2.corrections).toEqual(r1.corrections);
  });

  it("指纹与断言：谁(operator)/口径(source)/scope 参与；携带 from/until", async () => {
    const r = await applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true });
    expect(r.fingerprint).toContain("cost-wb:");
    expect(r.fingerprint).toBe(costWritebackFingerprint(req()));
  });

  it("口径变化（显式 0.5 → 静态）→ 新指纹各自落痕，旧口径重复仍去重", async () => {
    const s1 = await applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true }); // 静态
    const explicit = await applyCostWriteback(db, req({ source: "explicit", explicitCost: 0.5 }), clicks(), {
      basis,
      skipBotCost: true,
    }); // 新指纹
    expect(s1.fingerprint).not.toBe(explicit.fingerprint);
    expect(explicit.auditInserted).toBe(1);
    const s2 = await applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true }); // 旧静态重复
    expect(s2.auditInserted).toBe(0);
    expect((await auditRows()).length).toBe(2); // 静态 1 + 显式 1，无重复
  });

  it("#1746 C1-6：并发同指纹调用通过 cost_writeback_runs 主键原子抢占，仅写 1 条审计与运行记录", async () => {
    const [a, b] = await Promise.all([
      applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true }),
      applyCostWriteback(db, req(), clicks(), { basis, skipBotCost: true }),
    ]);
    expect(a.auditInserted + b.auditInserted).toBe(1);
    expect([a.auditAlreadyPresent, b.auditAlreadyPresent].sort()).toEqual([false, true]);
    expect((await auditRows()).length).toBe(1);
    const runs = (await db.prepare("SELECT idempotency_key FROM cost_writeback_runs").all()).results;
    expect(runs.length).toBe(1);
  });
});
