// offer-capacity-counter-module.test.ts —— #632+#633 容量计数与点击后备分配回归。
// 真实 SQLite（完整迁移链）；写路径"今天"固定（vi.setSystemTime），读路径显式 nowMs。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { writePostbackConversion } from "./conversions";
import { resolveCapacityOffer } from "./offer-capacity";
import { reconcileCapacityCounters } from "./offer-capacity-count-reconcile";
import { createTestD1 } from "./testing/sqlite-d1";

const NOW = Date.parse("2026-11-29T04:17:00.000Z"); // 固定"今天"（UTC 民事日 11-29）
const today = (h: number) => `2026-11-29T0${h}:00:00.000Z`;

describe("#632/#633 offer capacity counter module", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => {
    // 复原时钟：useRealTimers 会丢弃假时钟，连同本用例内 setSystemTime 造成的时钟副作用一并清除，
    // 保证每个用例都从确定性起点开始（beforeEach 再 setSystemTime(NOW)）。时钟不跨用例泄漏。
    vi.useRealTimers();
    DB.close();
  });

  async function offer(
    id: number,
    {
      daily = 2,
      total = 20,
      tz = "UTC",
      alt = null,
    }: { daily?: number; total?: number; tz?: string; alt?: string | null } = {},
  ) {
    await DB.prepare(
      "INSERT INTO offers(id,name,url,conversion_cap_enabled,daily_cap,total_cap,conversion_timezone,alternative_offer_id) VALUES(?,?,?,1,?,?,?,?)",
    )
      .bind(id, `Offer ${id}`, `https://offer-${id}.example/`, daily, total, tz, alt)
      .run();
  }
  const convert = (id: string, createdAt: string, offerId = 1) =>
    writePostbackConversion(DB, {
      conversionId: id,
      clickId: id,
      campaignId: "1",
      offerId: String(offerId),
      status: "sale",
      createdAt,
    });
  const counter = (offerId: number) =>
    (DB as D1Database)
      .prepare("SELECT total_used, day_key, day_used FROM offer_capacity_counters WHERE offer_id = ?")
      .bind(String(offerId))
      .first<{ total_used: number; day_key: string | null; day_used: number }>();
  const resolved = async (offerId: number) => (await resolveCapacityOffer(DB, String(offerId), NOW))?.offerId ?? null;

  it("#633 迟到回传只增总计数；当日满额目标不重新入选；重复 tid 幂等；今日后续仍累加", async () => {
    await offer(1);
    await convert("a", today(1));
    await convert("b", today(2));
    expect(await counter(1)).toEqual({ total_used: 2, day_key: "2026-11-29", day_used: 2 });
    expect(await resolved(1)).toBeNull();
    await convert("late", "2026-11-28T21:00:00.000Z"); // 迟到（前一民事日）
    expect(await counter(1)).toEqual({ total_used: 3, day_key: "2026-11-29", day_used: 2 });
    expect(await resolved(1)).toBeNull();
    expect((await convert("late", "2026-11-28T21:00:00.000Z")).changes).toBe(0);
    expect(await counter(1)).toEqual({ total_used: 3, day_key: "2026-11-29", day_used: 2 });
    await convert("c", today(3));
    expect(await counter(1)).toEqual({ total_used: 4, day_key: "2026-11-29", day_used: 3 });
  });

  it("#632 聚合读取后、写回前的并发回传不被旧聚合覆盖", async () => {
    await offer(1);
    await convert("a", today(1));
    const originalPrepare = DB.prepare.bind(DB);
    let injected = false;
    DB.prepare = (sql: string) => {
      const stmt = originalPrepare(sql);
      if (!injected && sql.includes("COUNT(*) AS total_used")) {
        const bind = stmt.bind.bind(stmt);
        stmt.bind = (...params: unknown[]) => {
          const bound = bind(...params);
          const first = bound.first.bind(bound);
          bound.first = async () => {
            const result = await first();
            if (!injected) {
              injected = true;
              await convert("b", today(2)); // 对账读到旧聚合后、写回前提交第二笔
            }
            return result;
          };
          return bound;
        };
      }
      return stmt;
    };
    const report = await reconcileCapacityCounters(DB, { nowMs: NOW });
    DB.prepare = originalPrepare;
    expect(report).toMatchObject({ updated: 1, reset: 0 });
    expect(await counter(1)).toEqual({ total_used: 2, day_key: "2026-11-29", day_used: 2 });
    expect(await resolved(1)).toBeNull();
  });

  it("#632/#633 并发跨日回传不被陈旧对账回滚：新日桶守卫拒绝旧日写回", async () => {
    await offer(1);
    await convert("a", today(1));
    await convert("b", today(2));
    expect(await counter(1)).toEqual({ total_used: 2, day_key: "2026-11-29", day_used: 2 });
    const nextDay = Date.parse("2026-11-30T04:00:00.000Z");
    const originalPrepare = DB.prepare.bind(DB);
    let injected = false;
    DB.prepare = (sql: string) => {
      const stmt = originalPrepare(sql);
      if (!injected && sql.includes("COUNT(*) AS total_used")) {
        const bind = stmt.bind.bind(stmt);
        stmt.bind = (...params: unknown[]) => {
          const bound = bind(...params);
          const first = bound.first.bind(bound);
          bound.first = async () => {
            const result = await first();
            if (!injected) {
              injected = true;
              // 对账读到 11-29 旧聚合后、写回前，把"今天"推进到 11-30 并并发提交跨日回传。
              vi.setSystemTime(new Date(nextDay));
              await convert("c", "2026-11-30T01:00:00.000Z");
              expect(await counter(1)).toEqual({ total_used: 3, day_key: "2026-11-30", day_used: 1 });
            }
            return result;
          };
          return bound;
        };
      }
      return stmt;
    };
    const report = await reconcileCapacityCounters(DB, { nowMs: NOW }); // 对账仍停在 11-29（陈旧窗口）
    DB.prepare = originalPrepare;
    // 陈旧对账要在写回边界按 11-29 重写 2/11-29/2，但新日桶 11-30 已是 3/11-30/1 →
    // 日桶守卫 (11-29 >= 11-30 为假) 拒绝写回，保留并发跨日回传结果，不重复、不回滚。
    expect(report).toMatchObject({ updated: 0, reset: 0 });
    expect(await counter(1)).toEqual({ total_used: 3, day_key: "2026-11-30", day_used: 1 });
    expect((await resolveCapacityOffer(DB, "1", nextDay))?.offerId).toBe("1"); // 11-30 当日 1/2 未满仍放行
  });

  it("#632 分页截断不清真 Offer；真孤儿清零；二次完整轮无漂移零写", async () => {
    await offer(1);
    await offer(2);
    await convert("p1", today(1), 1);
    await convert("a", today(1), 2);
    await convert("b", today(2), 2);
    const firstRun = await reconcileCapacityCounters(DB, { nowMs: NOW, pageSize: 1, maxPages: 1 });
    expect(await counter(2)).toEqual({ total_used: 2, day_key: "2026-11-29", day_used: 2 }); // 未扫描不误清零
    expect(firstRun).toMatchObject({ reset: 0 });
    expect(await resolved(2)).toBeNull();
    await DB.prepare(
      "INSERT INTO offer_capacity_counters(offer_id,total_used,day_key,day_used,updated_at) VALUES('5',4,'2026-11-28',4,'2026-11-28T20:00:00.000Z')",
    ).run();
    const full = await reconcileCapacityCounters(DB, { nowMs: NOW });
    expect(full).toMatchObject({ updated: 0, reset: 1 });
    expect(await counter(5)).toEqual({ total_used: 0, day_key: null, day_used: 0 });
    const again = await reconcileCapacityCounters(DB, { nowMs: NOW });
    expect(again).toMatchObject({ updated: 0, reset: 0 });
  });

  it("#633 未来日事实不挤掉今天已满桶；事件日对账收敛", async () => {
    await offer(1, { daily: 1 });
    await convert("a", today(1)); // 今天 1/1 满
    await convert("future", "2026-11-30T03:00:00.000Z"); // 未来日：不挤占今天
    expect(await counter(1)).toEqual({ total_used: 2, day_key: "2026-11-29", day_used: 1 });
    expect(await resolved(1)).toBeNull(); // 今天仍拒绝
    await reconcileCapacityCounters(DB, { nowMs: Date.parse("2026-11-30T04:17:00.000Z") });
    // 事件日（11-30）对账收敛后：当日桶 1/1 仍拒绝（读取时刻必须是事件日）
    expect(await resolveCapacityOffer(DB, "1", Date.parse("2026-11-30T02:00:00.000Z"))).toBeNull();
  });

  it("冷点击容量读不扫描 conversions（单语句 offer+counter）", async () => {
    await offer(1);
    await convert("a", today(1));
    const prepare = vi.spyOn(DB, "prepare");
    await resolveCapacityOffer(DB, "1", NOW);
    const sqls = prepare.mock.calls.map((c) => String(c[0]));
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toMatch(/offer_capacity_counters/);
    expect(sqls.every((sql) => !/\bconversions\b/.test(sql))).toBe(true);
    prepare.mockRestore();
  });

  it("#632 日滚动释放：当日满额后跨日重新放行并继续计数", async () => {
    await offer(1);
    await convert("a", today(1));
    await convert("b", today(2));
    expect(await resolved(1)).toBeNull(); // 11-29 当日 2/2 满额
    // 跨到次日：读取时刻 now=11-30，day_key 仍停 11-29 → day_used 视为 0 → 日滚动后重新放行。
    const nextDay = Date.parse("2026-11-30T04:00:00.000Z");
    expect((await resolveCapacityOffer(DB, "1", nextDay))?.offerId).toBe("1");
    // 次日首笔转化：写入端今天也推进到 11-30 → day_key 前向切换、day_used 重新按当日计数。
    vi.setSystemTime(new Date(nextDay));
    await convert("c", "2026-11-30T01:00:00.000Z");
    expect(await counter(1)).toEqual({ total_used: 3, day_key: "2026-11-30", day_used: 1 });
    expect((await resolveCapacityOffer(DB, "1", nextDay))?.offerId).toBe("1"); // 1/2 未满
  });

  it("后备分配：A 满额落到可用 B，B 归因归 B；移除后备后受控无候选", async () => {
    await offer(1, { daily: 2, alt: "2" });
    await offer(2, { daily: 5 });
    await convert("a1", today(1), 1);
    await convert("a2", today(2), 1);
    expect(await resolved(1)).toBe("2");
    await convert("b1", today(1), 2);
    const attributed = await (DB as D1Database)
      .prepare("SELECT offer_id FROM conversions WHERE conversion_id='b1'")
      .first<{ offer_id: string }>();
    expect(attributed?.offer_id).toBe("2");
    await DB.prepare("UPDATE offers SET alternative_offer_id=NULL WHERE id='1'").run();
    expect(await resolved(1)).toBeNull();
  });

  it("#1746 PR 1.1: outbox 冲突归零 changes() 时，新转化仍精准计入 offer_capacity_counters 且重放不重复累加", async () => {
    await offer(1, { daily: 5, total: 20 });
    // 预先制造同 (conversion_id, target_index=0) 的 outbox 冲突记录，使 conversionOutboxStatement 返回 changes()=0。
    await DB.prepare(
      "INSERT INTO postback_outbox (conversion_id, target_index, method, url, state, available_at, updated_at) VALUES (?, 0, 'GET', 'https://s2s.example/pre', 'delivered', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z')",
    )
      .bind("outbox-conflict-1")
      .run();
    const outbox = [{ url: "https://s2s.example/pb", method: "GET" as const }];
    const first = await writePostbackConversion(
      DB,
      {
        conversionId: "outbox-conflict-1",
        clickId: "clk-outbox-1",
        campaignId: "1",
        offerId: "1",
        status: "sale",
        createdAt: today(1),
      },
      outbox,
    );
    expect(first.inserted).toBe(true);
    expect(await counter(1)).toEqual({ total_used: 1, day_key: "2026-11-29", day_used: 1 });
    // 幂等重放不得重复累加。
    const replay = await writePostbackConversion(
      DB,
      {
        conversionId: "outbox-conflict-1",
        clickId: "clk-outbox-1",
        campaignId: "1",
        offerId: "1",
        status: "sale",
        createdAt: today(1),
      },
      outbox,
    );
    expect(replay.changes).toBe(0);
    expect(await counter(1)).toEqual({ total_used: 1, day_key: "2026-11-29", day_used: 1 });
    // 跨日新转化即使 outbox 再次冲突，switchDay 仍基于 audit_write_token 精准切换当日桶。
    await DB.prepare(
      "INSERT INTO postback_outbox (conversion_id, target_index, method, url, state, available_at, updated_at) VALUES (?, 0, 'GET', 'https://s2s.example/pre2', 'delivered', '2026-11-30T00:00:00.000Z', '2026-11-30T00:00:00.000Z')",
    )
      .bind("outbox-conflict-2")
      .run();
    const nextDay = Date.parse("2026-11-30T04:00:00.000Z");
    vi.setSystemTime(new Date(nextDay));
    const second = await writePostbackConversion(
      DB,
      {
        conversionId: "outbox-conflict-2",
        clickId: "clk-outbox-2",
        campaignId: "1",
        offerId: "1",
        status: "sale",
        createdAt: "2026-11-30T01:00:00.000Z",
      },
      outbox,
    );
    expect(second.inserted).toBe(true);
    expect(await counter(1)).toEqual({ total_used: 2, day_key: "2026-11-30", day_used: 1 });
  });

  it("#1746 C1-2 clearOrphanCounters 键集分页、maxOrphanPages 预算与 deadlineMs 截断", async () => {
    const insertOrphan = (id: string) =>
      DB.prepare(
        "INSERT INTO offer_capacity_counters(offer_id,total_used,day_key,day_used,updated_at) VALUES(?,3,'2026-11-28',3,'2026-11-28T20:00:00.000Z')",
      )
        .bind(id)
        .run();
    await insertOrphan("10");
    await insertOrphan("20");
    await insertOrphan("30");

    const expired = await reconcileCapacityCounters(DB, { nowMs: NOW, deadlineMs: NOW - 1 });
    expect(expired).toMatchObject({ offers: 0, updated: 0, reset: 0, pages: 0, orphanPages: 0, truncated: true });
    expect(await counter(10)).toMatchObject({ total_used: 3 });

    const capped = await reconcileCapacityCounters(DB, { nowMs: NOW, orphanPageSize: 1, maxOrphanPages: 1 });
    expect(capped).toMatchObject({ reset: 1, orphanPages: 1, truncated: true });
    expect(await counter(10)).toEqual({ total_used: 0, day_key: null, day_used: 0 });
    expect(await counter(20)).toMatchObject({ total_used: 3 });
    expect(await counter(30)).toMatchObject({ total_used: 3 });

    const full = await reconcileCapacityCounters(DB, { nowMs: NOW, orphanPageSize: 1, maxOrphanPages: 10 });
    expect(full).toMatchObject({ reset: 2, orphanPages: 4, truncated: false });
    expect(await counter(20)).toEqual({ total_used: 0, day_key: null, day_used: 0 });
    expect(await counter(30)).toEqual({ total_used: 0, day_key: null, day_used: 0 });
  });});
