import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import type { DbLike } from "../infra/db";
import { loadCapHitMetric, loadClickCost, loadConversionDropMetric, loadRoiMetric } from "./alarm-metrics";
import { BLOCKED_INDEX_EXCLUSION, CLICK_AE_DATASETS } from "./ae-dataset";
import type { AlarmScope } from "./alarm-rules";
const DATASET = CLICK_AE_DATASETS.production;
const BLOCKED = BLOCKED_INDEX_EXCLUSION;

/** 最小 AnalyticsSQLBinding mock（queryReport 只调 ai.query → { data }）。 */
function mockAi(rows: Array<{ cost?: number | string }>, captureSql?: (sql: string, params: unknown) => void) {
  return {
    query: async ({ query, params }: { query: string; params: unknown }) => {
      captureSql?.(query, params);
      return { data: rows };
    },
  } as unknown as AnalyticsSQLBinding;
}

const NOW = Date.parse("2026-12-06T08:00:00.000Z"); // current window [12-05T08, 12-06T08)
const WINDOW = 24 * 3_600_000;

async function seed(db: DbLike, countsAt: Array<[number, number]>) {
  for (const [offsetMs, n] of countsAt) {
    for (let i = 0; i < n; i++) {
      await db
        .prepare(
          "INSERT INTO conversions(conversion_id, click_id, offer_id, created_at, capacity_counted) VALUES(?, 'click-x', '1', ?, 1)",
        )
        .bind(`conv-${offsetMs}-${i}`, new Date(NOW - offsetMs).toISOString())
        .run();
    }
  }
}

describe("loadConversionDropMetric（#953 转化骤降指标）", () => {
  it("当前窗口 20、前一窗口 100 → { current:20, previous:100 }", async () => {
    const db = await createTestD1();
    await seed(db, [
      [2 * 3_600_000, 20], // ~current window
      [26 * 3_600_000, 100], // ~previous window
    ]);
    expect(await loadConversionDropMetric(db, NOW, WINDOW)).toEqual({ current: 20, previous: 100 });
  });

  it("两窗口均无数据 → { current:0, previous:0 }", async () => {
    const db = await createTestD1();
    expect(await loadConversionDropMetric(db, NOW, WINDOW)).toEqual({ current: 0, previous: 0 });
  });

  it("窗口边界正确（不把前一天算进 current）", async () => {
    const db = await createTestD1();
    await seed(db, [[25 * 3_600_000, 7]]); // just before current window start → previous
    expect(await loadConversionDropMetric(db, NOW, WINDOW)).toEqual({ current: 0, previous: 7 });
  });
});

async function seedRevenue(db: DbLike, revenue: number, status = "approved") {
  await db
    .prepare(
      "INSERT INTO conversions(conversion_id, click_id, offer_id, created_at, capacity_counted, revenue, status) VALUES(?, 'click-r', '1', ?, 1, ?, ?)",
    )
    .bind(`rev-${revenue}-${status}`, new Date(NOW - 2_000_000).toISOString(), revenue, status)
    .run();
}

describe("loadRoiMetric（#953 ROI 指标）", () => {
  it("收入 120、成本 100 → roi 0.2", async () => {
    const db = await createTestD1();
    await seedRevenue(db, 120);
    expect(await loadRoiMetric(db, 100, NOW, WINDOW)).toEqual({ roi: 0.2 });
  });

  it("成本缺失（null）→ roi null", async () => {
    const db = await createTestD1();
    await seedRevenue(db, 50);
    expect(await loadRoiMetric(db, null, NOW, WINDOW)).toEqual({ roi: null });
  });

  it("只计入 approved（rejected 不计入收入）", async () => {
    const db = await createTestD1();
    await seedRevenue(db, 100, "approved");
    await seedRevenue(db, 999, "rejected");
    expect(await loadRoiMetric(db, 100, NOW, WINDOW)).toEqual({ roi: 0 }); // revenue=100, cost=100
  });
});

describe("loadClickCost（#953 AE 点击成本，复用 summaryClicksQuery）", () => {
  it("AE 返回 cost → 数值；SQL 用 SUM(double2) + since/until", async () => {
    let sql = "";
    let params: unknown;
    const ai = mockAi([{ cost: 120.5 }], (s, p) => {
      sql = s;
      params = p;
    });
    expect(await loadClickCost(ai, DATASET, "2026-12-05T08:00:00.000Z", "2026-12-06T08:00:00.000Z")).toBe(120.5);
    expect(sql).toContain("SUM(double2)          AS cost");
    expect((params as Record<string, string>).since).toBe("2026-12-05T08:00:00.000Z");
    expect((params as Record<string, string>).until).toBe("2026-12-06T08:00:00.000Z");
  });

  it("AE 无数据 → null", async () => {
    expect(await loadClickCost(mockAi([]), DATASET, "2026-12-05T08:00:00.000Z", "2026-12-06T08:00:00.000Z")).toBeNull();
  });

  it("非法 cost → null", async () => {
    expect(await loadClickCost(mockAi([{ cost: "NaN" }]), DATASET, "a", "b")).toBeNull();
  });
});

describe("loadCapHitMetric（#1196 Offer 日容量指标）", () => {
  it("无启用 cap 的 Offer 时安全返回 null", async () => {
    const db = await createTestD1();
    expect(await loadCapHitMetric(db)).toBeNull();
  });

  it("读取最高使用率 Offer 的 day_used / daily_cap", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO offers (id, name, url, status, conversion_cap_enabled, daily_cap) VALUES
        (1, 'Offer Low', 'https://a.example', 'active', 1, 100),
        (2, 'Offer High', 'https://b.example', 'active', 1, 50);
      INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at) VALUES
        ('1', 20, '2026-12-06', 20, '2026-12-06T08:00:00.000Z'),
        ('2', 45, '2026-12-06', 45, '2026-12-06T08:00:00.000Z');
    `);
    expect(await loadCapHitMetric(db)).toEqual({ capUsed: 45, capLimit: 50 });
  });
});

/** #1185 D4 F4：按作用域播种转化（campaign_id / offer_id 过滤隔离用）。 */
async function seedScopedConversion(
  db: DbLike,
  input: {
    id: string;
    atMs: number;
    campaignId?: string;
    offerId?: string;
    revenue?: number;
    status?: string;
  },
) {
  await db
    .prepare(
      `INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at, capacity_counted, revenue, status)
       VALUES(?, 'click-scoped', ?, ?, ?, 1, ?, ?)`,
    )
    .bind(
      input.id,
      input.campaignId ?? null,
      input.offerId ?? "1",
      new Date(input.atMs).toISOString(),
      input.revenue ?? 0,
      input.status ?? "approved",
    )
    .run();
}

const SCOPE_CAMPAIGN_A: AlarmScope = { scopeType: "campaign", scopeId: "11" };
const SCOPE_CAMPAIGN_B: AlarmScope = { scopeType: "campaign", scopeId: "22" };
const SCOPE_OFFER_1: AlarmScope = { scopeType: "offer", scopeId: "1" };
const SCOPE_OFFER_2: AlarmScope = { scopeType: "offer", scopeId: "2" };

describe("loadConversionDropMetric 作用域隔离（#1185 D4 F4）", () => {
  it("campaign scope 只统计该 campaign 的转化（A 看不到 B）", async () => {
    const db = await createTestD1();
    const current = NOW - 2 * 3_600_000;
    const previous = NOW - 26 * 3_600_000;
    // A: current 20 / previous 100；B: current 5 / previous 100
    for (let i = 0; i < 20; i++) await seedScopedConversion(db, { id: `a-c-${i}`, atMs: current, campaignId: "11" });
    for (let i = 0; i < 100; i++) await seedScopedConversion(db, { id: `a-p-${i}`, atMs: previous, campaignId: "11" });
    for (let i = 0; i < 5; i++) await seedScopedConversion(db, { id: `b-c-${i}`, atMs: current, campaignId: "22" });
    for (let i = 0; i < 100; i++) await seedScopedConversion(db, { id: `b-p-${i}`, atMs: previous, campaignId: "22" });

    expect(await loadConversionDropMetric(db, NOW, WINDOW, SCOPE_CAMPAIGN_A)).toEqual({ current: 20, previous: 100 });
    expect(await loadConversionDropMetric(db, NOW, WINDOW, SCOPE_CAMPAIGN_B)).toEqual({ current: 5, previous: 100 });
    expect(await loadConversionDropMetric(db, NOW, WINDOW)).toEqual({ current: 25, previous: 200 }); // account = 全量
  });

  it("offer scope 只统计该 offer 的转化（A 看不到 B）", async () => {
    const db = await createTestD1();
    const current = NOW - 2 * 3_600_000;
    const previous = NOW - 26 * 3_600_000;
    for (let i = 0; i < 3; i++)
      await seedScopedConversion(db, { id: `o1-c-${i}`, atMs: current, campaignId: "11", offerId: "1" });
    for (let i = 0; i < 9; i++)
      await seedScopedConversion(db, { id: `o1-p-${i}`, atMs: previous, campaignId: "11", offerId: "1" });
    for (let i = 0; i < 7; i++)
      await seedScopedConversion(db, { id: `o2-c-${i}`, atMs: current, campaignId: "11", offerId: "2" });
    for (let i = 0; i < 40; i++)
      await seedScopedConversion(db, { id: `o2-p-${i}`, atMs: previous, campaignId: "11", offerId: "2" });

    expect(await loadConversionDropMetric(db, NOW, WINDOW, SCOPE_OFFER_1)).toEqual({ current: 3, previous: 9 });
    expect(await loadConversionDropMetric(db, NOW, WINDOW, SCOPE_OFFER_2)).toEqual({ current: 7, previous: 40 });
  });
});

describe("loadRoiMetric 作用域隔离（#1185 D4 F4）", () => {
  it("campaign scope 收入只算该 campaign（A 亏 B 赚互不掩盖）", async () => {
    const db = await createTestD1();
    await seedScopedConversion(db, {
      id: "rev-a",
      atMs: NOW - 2_000_000,
      campaignId: "11",
      offerId: "1",
      revenue: 120,
    });
    await seedScopedConversion(db, {
      id: "rev-b",
      atMs: NOW - 2_000_000,
      campaignId: "22",
      offerId: "1",
      revenue: 999,
    });
    // 成本 100：A 收入 120 → roi 0.2；B 收入 999 → roi 8.99；账户合计 1119 → 10.19。
    expect(await loadRoiMetric(db, 100, NOW, WINDOW, SCOPE_CAMPAIGN_A)).toEqual({ roi: 0.2 });
    expect(await loadRoiMetric(db, 100, NOW, WINDOW, SCOPE_CAMPAIGN_B)).toEqual({ roi: 8.99 });
    expect(await loadRoiMetric(db, 100, NOW, WINDOW)).toEqual({ roi: 10.19 });
  });

  it("offer scope 收入只算该 offer，仍只计 approved", async () => {
    const db = await createTestD1();
    await seedScopedConversion(db, {
      id: "rev-o1",
      atMs: NOW - 2_000_000,
      campaignId: "11",
      offerId: "1",
      revenue: 60,
    });
    await seedScopedConversion(db, {
      id: "rev-o1-rej",
      atMs: NOW - 2_000_000,
      campaignId: "11",
      offerId: "1",
      revenue: 500,
      status: "rejected",
    });
    await seedScopedConversion(db, {
      id: "rev-o2",
      atMs: NOW - 2_000_000,
      campaignId: "11",
      offerId: "2",
      revenue: 400,
    });
    expect(await loadRoiMetric(db, 100, NOW, WINDOW, SCOPE_OFFER_1)).toEqual({ roi: -0.4 }); // (60-100)/100
    expect(await loadRoiMetric(db, 100, NOW, WINDOW, SCOPE_OFFER_2)).toEqual({ roi: 3 }); // (400-100)/100
  });
});

describe("loadClickCost 作用域过滤 + AE SQL 参数断言（#1185 D4 F4）", () => {
  function capture(rows: Array<{ cost?: number | string }>) {
    let sql = "";
    let params: Record<string, string> = {};
    const ai = mockAi(rows, (s, p) => {
      sql = s;
      params = p as Record<string, string>;
    });
    return { ai, read: () => ({ sql, params }) };
  }

  it("campaign filter → index1 = $campaign，参数绑定 campaign id", async () => {
    const c = capture([{ cost: 30 }]);
    expect(
      await loadClickCost(c.ai, DATASET, "2026-12-05T08:00:00.000Z", "2026-12-06T08:00:00.000Z", {
        campaignId: "11",
      }),
    ).toBe(30);
    const { sql, params } = c.read();
    expect(sql).toContain("index1 = $campaign");
    expect(sql).not.toContain("blob2 = $offer");
    expect(params.campaign).toBe("11");
    expect(params.offer).toBeUndefined();
    expect(params.since).toBe("2026-12-05T08:00:00.000Z");
    expect(params.until).toBe("2026-12-06T08:00:00.000Z");
  });

  it("offer filter → blob2 = $offer，参数绑定 offer id，并排除名单拦截点击", async () => {
    const c = capture([{ cost: 12.5 }]);
    expect(
      await loadClickCost(c.ai, DATASET, "2026-12-05T08:00:00.000Z", "2026-12-06T08:00:00.000Z", {
        offerId: "7",
      }),
    ).toBe(12.5);
    const { sql, params } = c.read();
    expect(sql).toContain("blob2 = $offer");
    expect(sql).not.toContain("index1 = $campaign");
    expect(sql).toContain(BLOCKED);
    expect(params.offer).toBe("7");
    expect(params.campaign).toBeUndefined();
  });

  it("campaign+offer 同时过滤时两条条件都绑定", async () => {
    const c = capture([{ cost: 5 }]);
    expect(await loadClickCost(c.ai, DATASET, "a", "b", { campaignId: "11", offerId: "7" })).toBe(5);
    const { sql, params } = c.read();
    expect(sql).toContain("index1 = $campaign");
    expect(sql).toContain("blob2 = $offer");
    expect(params).toMatchObject({ campaign: "11", offer: "7", since: "a", until: "b" });
  });

  it("无过滤（account scope）→ 全账户口径 + 名单拦截排除，不绑定 campaign/offer", async () => {
    const c = capture([{ cost: 100 }]);
    expect(await loadClickCost(c.ai, DATASET, "2026-12-05T08:00:00.000Z", "2026-12-06T08:00:00.000Z")).toBe(100);
    const { sql, params } = c.read();
    expect(sql).toContain(BLOCKED);
    expect(sql).not.toContain("$campaign");
    expect(sql).not.toContain("$offer");
    expect(Object.keys(params).sort()).toEqual(["since", "until"]);
  });
});

describe("loadCapHitMetric Offer 作用域（#1185 D4 F4）", () => {
  it("指定 offerId 只读该 Offer 的 day_used/daily_cap（A 不读 B 的高占用）", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO offers (id, name, url, status, conversion_cap_enabled, daily_cap) VALUES
        (1, 'Offer A', 'https://a.example', 'active', 1, 100),
        (2, 'Offer B', 'https://b.example', 'active', 1, 100);
      INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at) VALUES
        ('1', 10, '2026-12-06', 10, '2026-12-06T08:00:00.000Z'),
        ('2', 95, '2026-12-06', 95, '2026-12-06T08:00:00.000Z');
    `);
    expect(await loadCapHitMetric(db, "1")).toEqual({ capUsed: 10, capLimit: 100 });
    expect(await loadCapHitMetric(db, "2")).toEqual({ capUsed: 95, capLimit: 100 });
    expect(await loadCapHitMetric(db)).toEqual({ capUsed: 95, capLimit: 100 }); // legacy account = 最高使用率
  });

  it("归档 / 未启用 cap / 不存在的 Offer → null", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO offers (id, name, url, status, conversion_cap_enabled, daily_cap, archived_at) VALUES
        (1, 'Archived', 'https://a.example', 'active', 1, 100, '2026-12-01T00:00:00.000Z'),
        (2, 'No Cap', 'https://b.example', 'active', 0, 100, NULL);
      INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at) VALUES
        ('1', 95, '2026-12-06', 95, '2026-12-06T08:00:00.000Z'),
        ('2', 95, '2026-12-06', 95, '2026-12-06T08:00:00.000Z');
    `);
    expect(await loadCapHitMetric(db, "1")).toBeNull();
    expect(await loadCapHitMetric(db, "2")).toBeNull();
    expect(await loadCapHitMetric(db, "999")).toBeNull();
  });
});
