import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOT_OFFER_SQL, resolveCapacityOffer } from "./offer-capacity";
import { createTestD1 } from "./testing/sqlite-d1";

describe("#perf 点击热路径 capacity：不论 cap 开关都只发一次 D1 往返", () => {
  let DB: any;
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => DB.close());

  const now = Date.parse("2026-11-10T02:00:00.000Z");

  /** 用 fetch 计数代理：每次 prepare→first 记一次往返。 */
  function wrapWithRoundTripCounter(db: any) {
    const calls: string[] = [];
    const proxy = {
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        return {
          bind: (...a: unknown[]) => ({
            first: async () => {
              calls.push(sql.slice(0, 40));
              return stmt.bind(...a).first();
            },
            all: async () => {
              calls.push(sql.slice(0, 40));
              return stmt.bind(...a).all();
            },
          }),
        };
      },
      batch: async (stmts: unknown[]) => {
        calls.push("batch");
        return db.batch(stmts);
      },
    };
    db.withSession = vi.fn().mockReturnValue(proxy);
    return calls;
  }

  it("cap 开启的 Offer 只做一次 D1 往返（含计数器）", async () => {
    await DB.prepare(
      "INSERT INTO offers (id,name,url,conversion_cap_enabled,daily_cap,conversion_timezone) VALUES (1,'Cap','https://o1.example/',1,10,'Asia/Shanghai')",
    ).run();
    await DB.prepare(
      "INSERT INTO offer_capacity_counters (offer_id,total_used,day_key,day_used,updated_at) VALUES ('1',4,'2026-11-09',4,'2026-11-09T00:00:00Z')",
    ).run();

    const calls = wrapWithRoundTripCounter(DB);
    const r = await resolveCapacityOffer(DB, "1", now);
    expect(r).toMatchObject({ offerId: "1", url: "https://o1.example/" });
    expect(calls.length).toBe(1);
  });

  it("未开 cap 的 Offer 也只做一次 D1 往返", async () => {
    await DB.prepare(
      "INSERT INTO offers (id,name,url,conversion_cap_enabled,conversion_timezone) VALUES (9,'NoCap','https://n.example/',0,'Asia/Shanghai')",
    ).run();
    const calls = wrapWithRoundTripCounter(DB);
    const r = await resolveCapacityOffer(DB, "9", now);
    expect(r?.capacity.exhausted).toBe(false);
    expect(calls.length).toBe(1);
  });

  it("cap 计数器缺失时按 0 计，不伪造用量", async () => {
    await DB.prepare(
      "INSERT INTO offers (id,name,url,conversion_cap_enabled,daily_cap,conversion_timezone) VALUES (2,'Cap2','https://o2.example/',1,5,'UTC')",
    ).run();
    wrapWithRoundTripCounter(DB);
    const r = await resolveCapacityOffer(DB, "2", now);
    expect(r).toMatchObject({ offerId: "2", capacity: { enabled: true, exhausted: false, day: { used: 0 } } });
  });

  it("HOT_OFFER_SQL 不触碰 conversions 表，且全部走主键/索引查找", () => {
    // #379 守卫不变式：热容量路径禁止触碰 conversions（那是配额统计，非点击判重）。
    const plan = (DB.raw.prepare(`EXPLAIN QUERY PLAN ${HOT_OFFER_SQL}`).all("1") as Array<{ detail: string }>).map(
      (r) => r.detail,
    );
    expect(plan.join("\n")).not.toMatch(/conversions/i);
    expect(plan.join("\n")).not.toMatch(/^SCAN /m);
    expect(plan.join("\n")).toContain("offer_capacity_counters");
  });
});
