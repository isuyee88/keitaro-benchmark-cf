// offer-capacity-count-reconcile.test.ts —— #379 物化容量计数器：写入递增、点击 O(1) 读、对账自愈。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeConversion, writePostbackConversion } from "./conversions";
import { offerCapacityDay, resolveCapacityOffer } from "./offer-capacity";
import { reconcileCapacityCounters } from "./offer-capacity-count-reconcile";
import { createTestD1 } from "./testing/sqlite-d1";

const NOW = Date.parse("2026-11-10T02:00:00.000Z"); // Asia/Shanghai 2026-11-10

describe("#379 offer capacity counters", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => DB.close());

  async function offer(id = 1, dailyCap = 10, timezone = "Asia/Shanghai") {
    await DB.prepare(
      "INSERT INTO offers(id,name,url,conversion_cap_enabled,daily_cap,conversion_timezone) VALUES(?,?,?,1,?,?)",
    )
      .bind(id, "Cap", `https://offer-${id}.example/`, dailyCap, timezone)
      .run();
  }
  const counter = (offerId: string) =>
    DB.prepare("SELECT total_used, day_key, day_used FROM offer_capacity_counters WHERE offer_id = ?")
      .bind(offerId)
      .first();

  it("完整迁移后容量计数表可按 Offer 读取", async () => {
    expect(await counter("1")).toBeNull();
  });

  it("postback 转化与转化写入同一批次递增；跨民事日按 Offer 时区拆分 day_key/day_used", async () => {
    // #633 写路径以"请求构建时今天"为界：该测试把写入端今天固定到 11-11（上海），
    // 使 11-10 两笔为"昨日/迟到"、11-11 一笔为"今天"——验证正向切换与累积语义。
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T02:00:00.000Z"));
    try {
      await offer();
      await writePostbackConversion(DB, {
        conversionId: "c1",
        clickId: "k1",
        campaignId: "1",
        offerId: "1",
        status: "sale",
        createdAt: "2026-11-10T00:00:00.000Z", // 上海 11-10 08:00
      });
      expect(await counter("1")).toEqual({ total_used: 1, day_key: "2026-11-10", day_used: 1 });
      // 同一天第二笔：day_used 累加
      await writePostbackConversion(DB, {
        conversionId: "c2",
        clickId: "k2",
        campaignId: "1",
        offerId: "1",
        status: "sale",
        createdAt: "2026-11-10T06:00:00.000Z",
      });
      expect(await counter("1")).toEqual({ total_used: 2, day_key: "2026-11-10", day_used: 2 });
      // 跨到不同民事日（今天 11-11）：day_key 前向切换、day_used 重算、total_used 继续累加
      await writePostbackConversion(DB, {
        conversionId: "c3",
        clickId: "k3",
        campaignId: "1",
        offerId: "1",
        status: "sale",
        createdAt: "2026-11-11T00:00:00.000Z", // 上海 11-11
      });
      expect(await counter("1")).toEqual({ total_used: 3, day_key: "2026-11-11", day_used: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("只对新增的 capacity_counted=1 转化递增：重复回放、非计数状态、金额更新都不重复计数", async () => {
    await offer();
    const sale = {
      conversionId: "c1",
      clickId: "k1",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T00:00:00.000Z",
    };
    await writePostbackConversion(DB, sale);
    expect(await counter("1")).toMatchObject({ total_used: 1, day_used: 1 });
    // 完全相同的重复回放：不新增计数
    expect((await writePostbackConversion(DB, sale)).changes).toBe(0);
    expect(await counter("1")).toMatchObject({ total_used: 1, day_used: 1 });
    // 已计数行金额更新：也不重复计数（沿用已存在的贡献）
    await writePostbackConversion(DB, { ...sale, revenue: 50 });
    expect(await counter("1")).toMatchObject({ total_used: 1, day_used: 1 });
    // 新行的非计数状态（rejected → capacity_counted=0）：不递增
    await writePostbackConversion(DB, {
      conversionId: "rej",
      clickId: "k2",
      campaignId: "1",
      offerId: "1",
      status: "rejected",
      createdAt: "2026-11-10T01:00:00.000Z",
    });
    expect(await counter("1")).toMatchObject({ total_used: 1, day_used: 1 });
  });

  it("import 路径（writeConversion）也会递增计数器", async () => {
    await offer();
    await writeConversion(DB, {
      conversionId: "imp",
      clickId: "k",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T00:00:00.000Z",
    });
    await writeConversion(DB, { conversionId: "imp", clickId: "k", campaignId: "1", offerId: "1", status: "sale" });
    expect(await DB.prepare("SELECT COUNT(*) AS n FROM conversions").first()).toEqual({ n: 1 });
    expect(await counter("1")).toMatchObject({ total_used: 1, day_used: 1 });
  });

  it("点击读（capped）用物化计数器，只发一条查询（offer+counter LEFT JOIN）、绝不扫 conversions", async () => {
    await offer(1, 5); // daily_cap 高于用量 → 未耗尽，resolve 返回该 Offer
    await writePostbackConversion(DB, {
      conversionId: "c1",
      clickId: "k1",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T00:00:00.000Z",
    });
    await writePostbackConversion(DB, {
      conversionId: "c2",
      clickId: "k2",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T01:00:00.000Z",
    });
    const prepare = vi.spyOn(DB, "prepare");
    const r = await resolveCapacityOffer(DB, "1", NOW);
    const sqls = prepare.mock.calls.map((call) => String(call[0]));
    // 热路径只发一条查询：offer 行与物化计数器经 LEFT JOIN 一次取回，cap 开关都只花一次往返。
    expect(sqls).toHaveLength(1);
    expect(sqls.every((sql) => !/JOIN\s+conversions|\bconversions\b/.test(sql))).toBe(true);
    expect(sqls[0]).toMatch(/offer_capacity_counters/);
    // 计数器口径驱动 used（未耗尽）。
    expect(r?.capacity).toMatchObject({ offerId: "1", enabled: true, exhausted: false });
    expect(r?.capacity.day.used).toBe(2);
    expect(r?.capacity.total.used).toBe(2);
    prepare.mockRestore();
  });

  it("点击读按 day_key 对齐当前民事日：计数器还停在昨天 → 今日 day_used 为 0（不过度耗尽）", async () => {
    await offer(1, 2);
    await DB.prepare(
      "INSERT INTO offer_capacity_counters(offer_id,total_used,day_key,day_used,updated_at) VALUES(?,?,?,?,?)",
    )
      .bind("1", 3, "2026-11-09", 3, "2026-11-09T20:00:00.000Z")
      .run();
    const r = await resolveCapacityOffer(DB, "1", NOW);
    expect(r?.capacity).toMatchObject({ day: { used: 0, limit: 2, remaining: 2 } });
    expect(r?.capacity.total.used).toBe(3);
    expect(r?.capacity.exhausted).toBe(false);
  });

  it("每日对账从 conversions 重建一个已漂移的计数器", async () => {
    await offer(1, 10);
    await writePostbackConversion(DB, {
      conversionId: "a",
      clickId: "ka",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T00:00:00.000Z",
    });
    await writePostbackConversion(DB, {
      conversionId: "b",
      clickId: "kb",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T02:00:00.000Z",
    });
    // 人为制造漂移（翻倍、错误 day）
    await DB.prepare(
      "UPDATE offer_capacity_counters SET total_used=7, day_used=7, day_key='2000-01-01' WHERE offer_id='1'",
    ).run();
    const now = Date.parse("2026-11-10T03:00:00.000Z"); // 上海 11-10
    const report = await reconcileCapacityCounters(DB, { nowMs: now });
    expect(report.updated).toBe(1);
    expect(await counter("1")).toEqual({ total_used: 2, day_key: "2026-11-10", day_used: 2 });
  });

  it("对账跳过无漂移的 Offer 并把孤儿计数器清零", async () => {
    await offer(1, 10);
    await writePostbackConversion(DB, {
      conversionId: "a",
      clickId: "ka",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T00:00:00.000Z",
    });
    // 孤儿计数器：offer 5 没有任何 counted 转化，但残留一个非零计数。
    await DB.prepare(
      "INSERT INTO offer_capacity_counters(offer_id,total_used,day_key,day_used,updated_at) VALUES('5',4,'2026-11-09',4,'2026-11-09T20:00:00.000Z')",
    ).run();
    const now = Date.parse("2026-11-10T03:00:00.000Z");
    const report = await reconcileCapacityCounters(DB, { nowMs: now });
    expect(report.updated).toBe(0); // offer 1 无漂移
    expect(report.reset).toBe(1); // offer 5 孤儿被清零
    expect(await counter("1")).toEqual({ total_used: 1, day_key: "2026-11-10", day_used: 1 });
    expect(await counter("5")).toEqual({ total_used: 0, day_key: null, day_used: 0 });
  });

  it("有界分页触发 maxPages 时持久化 app_meta 游标并在下一轮续扫完成 (#1746 PR 1.4)", async () => {
    await offer(1, 10);
    await offer(2, 10);
    await writePostbackConversion(DB, {
      conversionId: "c1",
      clickId: "k1",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      createdAt: "2026-11-10T00:00:00.000Z",
    });
    await writePostbackConversion(DB, {
      conversionId: "c2",
      clickId: "k2",
      campaignId: "1",
      offerId: "2",
      status: "sale",
      createdAt: "2026-11-10T01:00:00.000Z",
    });
    await DB.prepare("UPDATE offer_capacity_counters SET total_used=99").run();

    const first = await reconcileCapacityCounters(DB, { nowMs: NOW, pageSize: 1, maxPages: 1 });
    expect(first.offers).toBe(1);
    expect(first.updated).toBe(1);
    expect(first.truncated).toBe(true);
    const saved = await DB.prepare(
      "SELECT value FROM app_meta WHERE key = 'capacity_reconcile:counted_cursor'",
    ).first();
    expect(saved).toEqual({ value: "1" });

    const second = await reconcileCapacityCounters(DB, { nowMs: NOW, pageSize: 1, maxPages: 2 });
    expect(second.offers).toBe(1);
    expect(second.updated).toBe(1);
    expect(second.truncated).toBeUndefined();
    const cleared = await DB.prepare(
      "SELECT value FROM app_meta WHERE key = 'capacity_reconcile:counted_cursor'",
    ).first();
    expect(cleared).toEqual({ value: "" });
    expect(await counter("1")).toEqual({ total_used: 1, day_key: "2026-11-10", day_used: 1 });
    expect(await counter("2")).toEqual({ total_used: 1, day_key: "2026-11-10", day_used: 1 });
  });
});

describe("offerCapacityDay 民事日口径", () => {
  it("上海时区在 UTC 02:00 处于 11-10 并且截至 at 11-10 16:00Z", () => {
    expect(offerCapacityDay("Asia/Shanghai", NOW)).toMatchObject({
      localDate: "2026-11-10",
      since: "2026-11-09T16:00:00.000Z",
      until: "2026-11-10T16:00:00.000Z",
    });
  });
});
