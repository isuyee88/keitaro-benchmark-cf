import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import type { DbLike } from "../infra/db";
import { loadConversionDropMetric } from "./alarm-metrics";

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
