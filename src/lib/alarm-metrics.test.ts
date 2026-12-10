import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import type { DbLike } from "../infra/db";
import { loadCapHitMetric, loadClickCost, loadConversionDropMetric, loadRoiMetric } from "./alarm-metrics";
import { CLICK_AE_DATASETS } from "./ae-dataset";
const DATASET = CLICK_AE_DATASETS.production;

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
