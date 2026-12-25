// conversion-dimensions-backfill.test.ts —— AE→conversions 维度回填单测。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion } from "./conversions";
import {
  backfillConversionDimensions,
  fetchClickDimensionsFromAe,
  hasAnyDimension,
  retireMissingClicks,
} from "./conversion-dimensions-backfill";
import type { Env } from "../types";

describe("fetchClickDimensionsFromAe", () => {
  it("从 AE 行解析 country/device/os/browser 与 subId1..5，并按 clickId 去重建档", async () => {
    const env = {
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({
          data: [
            {
              clickId: "clk-1",
              country: "PH",
              device: "mobile",
              os: "android",
              browser: "chrome",
              subId1: "190609624",
              subId2: "s2",
              subId3: "s3",
              subId4: "",
              subId5: "vA",
            },
            { clickId: "clk-1", country: "US", device: "desktop", os: "windows", browser: "edge", subId1: "dup" },
            { clickId: "clk-2", country: "", device: "desktop", os: "macos", browser: "safari", subId1: "" },
          ],
        })),
      },
    } as unknown as Env;

    const map = await fetchClickDimensionsFromAe(env, ["clk-1", "clk-2"]);
    expect(map.size).toBe(2);
    expect(map.get("clk-1")).toMatchObject({
      country: "PH",
      device: "mobile",
      subId1: "190609624",
      subId5: "vA",
    });
    expect(map.get("clk-2")).toMatchObject({ country: null, subId1: null });
  });
});

describe("backfillConversionDimensions", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
  });

  function analyticsReturning(rows: Record<string, unknown>[]) {
    return {
      ANALYTICS_SQL: { query: vi.fn(async () => ({ data: rows })) },
    };
  }

  it("把 AE 点击维度回填到 conversions 空值列（仅补空，不覆盖已有 country）", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "clk-1", campaignId: "1", offerId: "final" });
    await writeConversion(db, { conversionId: "c2", clickId: "clk-2", campaignId: "1", offerId: "final" });

    const env = {
      DB: db,
      ...analyticsReturning([
        {
          clickId: "clk-1",
          country: "PH",
          device: "mobile",
          os: "android",
          browser: "chrome",
          subId1: "190609624",
          subId2: "s2",
          subId3: "s3",
          subId4: "",
          subId5: "",
        },
      ]),
    } as unknown as Env;

    // 预先给 c2 写一个显式 country（模拟已显式解析的转化），再在 D1 直接置空 c1 country。
    await db.prepare("UPDATE conversions SET country='KR' WHERE conversion_id='c2'").run();
    await db.prepare("UPDATE conversions SET country=NULL WHERE conversion_id='c1'").run();

    const stats = await backfillConversionDimensions(env, { limit: 25 });
    expect(stats.updated).toBe(1);
    expect(stats.missingClickIds).toEqual(["clk-2"]);

    const row = (await db
      .prepare("SELECT country, sub_id_1, device FROM conversions WHERE conversion_id='c1'")
      .first()) as Record<string, unknown>;
    expect(row).toMatchObject({ country: "PH", sub_id_1: "190609624", device: "mobile" });
    const kept = (await db.prepare("SELECT country FROM conversions WHERE conversion_id='c2'").first()) as Record<
      string,
      unknown
    >;
    expect(kept.country).toBe("KR"); // 已显式写入的 country 不被覆盖

    // 幂等：已回填的 c1 不再改动；c2 因 AE 无命中保持缺维度，updated 不增长
    const again = await backfillConversionDimensions(env, { limit: 25 });
    expect(again.updated).toBe(0);
  });

  it("老化缺 AE 事件的 click 记入 state 后不再被扫描（Cron 不空转）", async () => {
    // 8 小时前落库、AE 无事件的转化 → 首轮 missing 且被 retire。
    const old = new Date(Date.now() - 8 * 3600_000).toISOString();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind("old1", "ghost-click", "1", "final", old)
      .run();

    const env = {
      DB: db,
      ANALYTICS_SQL: { query: vi.fn(async () => ({ data: [] })) },
    } as unknown as Env;

    const first = await backfillConversionDimensions(env, { limit: 25 });
    expect(first.missingClickIds).toContain("ghost-click");
    expect(first.retired).toBe(1);

    // 二次扫描：ghost-click 已在 state，attempted=0 不再查 AE。
    const second = await backfillConversionDimensions(env, { limit: 25 });
    expect(second.attempted).toBe(0);

    // 新落库（5 分钟前）缺 AE 事件但未老化 → 不被 retire，保留重试机会。
    const fresh = new Date(Date.now() - 5 * 60_000).toISOString();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind("fresh1", "fresh-click", "1", "final", fresh)
      .run();
    const third = await backfillConversionDimensions(env, { limit: 25 });
    expect(third.missingClickIds).toContain("fresh-click");
    expect(third.retired).toBe(0);
  });

  it("AE 行存在但维度全空（parent/sparse click）也按缺失处理并老retire，避免每轮空转", async () => {
    expect(
      hasAnyDimension({
        country: null,
        device: null,
        os: null,
        browser: null,
        subId1: null,
        subId2: null,
        subId3: null,
        subId4: null,
        subId5: null,
        site: null,
        mobileOperator: null,
      }),
    ).toBe(false);
    expect(
      hasAnyDimension({
        country: "US",
        device: null,
        os: null,
        browser: null,
        subId1: null,
        subId2: null,
        subId3: null,
        subId4: null,
        subId5: null,
        site: null,
        mobileOperator: null,
      } as never),
    ).toBe(true);

    const old = new Date(Date.now() - 8 * 3600_000).toISOString();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind("sparse1", "sparse-click", "1", "final", old)
      .run();

    // AE 有这一行，但所有维度槽为空
    const env = {
      DB: db,
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({
          data: [
            {
              clickId: "sparse-click",
              country: "",
              device: "",
              os: "",
              browser: "",
              subId1: "",
              subId2: "",
              subId3: "",
              subId4: "",
              subId5: "",
            },
          ],
        })),
      },
    } as unknown as Env;

    const first = await backfillConversionDimensions(env, { limit: 25 });
    expect(first.missingClickIds).toContain("sparse-click");
    expect(first.retired).toBe(1);

    const second = await backfillConversionDimensions(env, { limit: 25 });
    expect(second.attempted).toBe(0); // 已被静默，不再空转
  });

  it("AE 命中且有部分维度的 click 写入后立即 retire，避免有限维度空转", async () => {
    const old = new Date(Date.now() - 2 * 3600_000).toISOString();
    // 该 click 落库已 2h（未达 6h 老化），但 AE 有行且给了 country（sub_id_1..5 永缺）
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind("part1", "partial-click", "1", "final", old)
      .run();

    const env = {
      DB: db,
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({
          data: [
            {
              clickId: "partial-click",
              country: "PH",
              device: "mobile",
              os: "android",
              browser: "chrome",
              subId1: "",
              subId2: "",
              subId3: "",
              subId4: "",
              subId5: "",
            },
          ],
        })),
      },
    } as unknown as Env;

    const first = await backfillConversionDimensions(env, { limit: 25 });
    expect(first.updated).toBe(1);
    expect(first.retired).toBe(1); // 命中即 retire（不等 6h 老化）

    const row = (await db.prepare("SELECT country FROM conversions WHERE conversion_id='part1'").first()) as Record<
      string,
      unknown
    >;
    expect(row.country).toBe("PH");

    const second = await backfillConversionDimensions(env, { limit: 25 });
    expect(second.attempted).toBe(0); // 立即 retired，不再空转
  });

  it("从 AE 的 b19/b20 回填 site 与 mobile_operator（此前这两列永远为空）", async () => {
    await writeConversion(db, { conversionId: "s1", clickId: "clk-site", campaignId: "1", offerId: "final" });
    const env = {
      DB: db,
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({
          data: [
            {
              clickId: "clk-site",
              country: "US",
              device: "desktop",
              os: "windows",
              browser: "chrome",
              subId1: "s1",
              subId2: "",
              subId3: "",
              subId4: "",
              subId5: "",
              reqCtx: JSON.stringify({ asOrganization: "Charter Communications LLC" }),
              ctx: JSON.stringify({ site: "198", externalId: "ext-1" }),
            },
          ],
        })),
      },
    } as unknown as Env;

    const stats = await backfillConversionDimensions(env, { limit: 25 });
    expect(stats.updated).toBe(1);
    const row = (await db
      .prepare("SELECT site, mobile_operator, country FROM conversions WHERE conversion_id='s1'")
      .first()) as Record<string, unknown>;
    expect(row).toMatchObject({
      site: "198",
      mobile_operator: "Charter Communications LLC",
      country: "US",
    });
  });

  it("ignoreRetired=true 时无视 conversion_backfill_state 重新扫描（补齐新增维度列）", async () => {
    await writeConversion(db, { conversionId: "r1", clickId: "clk-retired", campaignId: "1", offerId: "final" });
    await db
      .prepare("INSERT INTO conversion_backfill_state(click_id, reason) VALUES ('clk-retired','no_ae_event')")
      .run();
    const env = {
      DB: db,
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({
          data: [
            {
              clickId: "clk-retired",
              country: "PH",
              device: "mobile",
              os: "android",
              browser: "chrome",
              subId1: "s1",
              subId2: "",
              subId3: "",
              subId4: "",
              subId5: "",
              reqCtx: JSON.stringify({ mobileOperator: "Globe Telecom" }),
              ctx: JSON.stringify({ site: "77" }),
            },
          ],
        })),
      },
    } as unknown as Env;

    // 默认尊重 retire：不再扫描。
    expect((await backfillConversionDimensions(env, { limit: 25 })).attempted).toBe(0);
    // 显式 ignoreRetired：重新扫描并补齐 site/mobile_operator。
    const stats = await backfillConversionDimensions(env, { limit: 25, ignoreRetired: true });
    expect(stats.updated).toBe(1);
    const row = (await db
      .prepare("SELECT site, mobile_operator FROM conversions WHERE conversion_id='r1'")
      .first()) as Record<string, unknown>;
    expect(row).toMatchObject({ site: "77", mobile_operator: "Globe Telecom" });
  });

  it("#1746 C1-7：retireMissingClicks 批量查询与写入（50 个 clickId 仅 <= 2 次 D1 往返，消除 N+1）", async () => {
    const oldTs = new Date(Date.now() - 8 * 3600_000).toISOString();
    const freshTs = new Date(Date.now() - 60_000).toISOString();
    const clickIds = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const clickId = `clk-batch-${i}`;
      clickIds.add(clickId);
      const convId = `conv-batch-${i}`;
      await writeConversion(db, { conversionId: convId, clickId, campaignId: "1", offerId: "final" });
      await db
        .prepare("UPDATE conversions SET created_at = ?, country = NULL WHERE conversion_id = ?")
        .bind(i < 30 ? oldTs : freshTs, convId)
        .run();
    }

    let selectQueries = 0;
    let batchCalls = 0;
    const countedDb = {
      prepare(sql: string) {
        if (/^\s*SELECT\b/i.test(sql)) selectQueries += 1;
        return db.prepare(sql);
      },
      batch(stmts: unknown[]) {
        batchCalls += 1;
        return db.batch(stmts);
      },
    };
    const env = { DB: countedDb } as unknown as Env;

    const aged = await retireMissingClicks(env, clickIds, false);
    expect(aged.retired).toBe(30);
    expect(selectQueries + batchCalls).toBeLessThanOrEqual(2);

    selectQueries = 0;
    batchCalls = 0;
    const immediate = await retireMissingClicks(env, clickIds, true);
    expect(immediate.retired).toBe(50);
    expect(selectQueries).toBe(0);
    expect(batchCalls).toBe(1);
  });

  it("retire 原因区分 AE 命中回填（backfilled）与缺失老化（no_ae_event）", async () => {
    const oldTs = new Date(Date.now() - 8 * 3600_000).toISOString();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind("hit-1", "clk-hit-reason", "1", "final", oldTs)
      .run();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind("miss-1", "clk-miss-reason", "1", "final", oldTs)
      .run();

    const env = {
      DB: db,
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({
          data: [{ clickId: "clk-hit-reason", country: "US", device: "desktop", subId1: "s1" }],
        })),
      },
    } as unknown as Env;

    const stats = await backfillConversionDimensions(env, { limit: 25 });
    expect(stats.updated).toBe(1);
    expect(stats.retired).toBe(2);

    const hitState = (await db
      .prepare("SELECT reason FROM conversion_backfill_state WHERE click_id = ?")
      .bind("clk-hit-reason")
      .first()) as { reason: string } | null;
    const missState = (await db
      .prepare("SELECT reason FROM conversion_backfill_state WHERE click_id = ?")
      .bind("clk-miss-reason")
      .first()) as { reason: string } | null;

    expect(hitState?.reason).toBe("backfilled");
    expect(missState?.reason).toBe("no_ae_event");
  });
});
