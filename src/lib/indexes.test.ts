// indexes.test.ts —— PERF1：真实 SQLite 上验证 0004 索引被查询计划采用。
// 断言的是「查询计划」，不是结果值：出现 SCAN/TEMP B-TREE 即视为回归。
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { ENTITIES, ENTITY_NAMES, listEntity } from "./entities";
import { SUMMARY_CONVERSIONS_SQL } from "./report";

interface PlanRow {
  detail: string;
}

let db: any;

beforeAll(async () => {
  db = await createTestD1();
  db.raw
    .prepare(
      `INSERT INTO conversions (conversion_id, click_id, status, revenue, payout, created_at)
       VALUES ('c1', 'click1', 'approved', 10, 2, '2026-11-04T00:00:00Z')`,
    )
    .run();
});

afterAll(() => db?.close?.());

function plan(sql: string, ...params: unknown[]): string[] {
  return (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as PlanRow[]).map((r) => r.detail);
}

describe("conversions 读索引", () => {
  it("汇总查询走覆盖索引，无全表扫描", () => {
    const detail = plan(SUMMARY_CONVERSIONS_SQL, "2026-01-01T00:00:00Z").join("\n");
    expect(detail).toContain("USING COVERING INDEX idx_conversions_created_status_amounts");
    expect(detail).not.toMatch(/^SCAN conversions$/m);
  });

  it("campaign 列表有序命中复合索引，无临时 B-TREE", () => {
    const detail = plan("SELECT * FROM conversions WHERE campaign_id = ? ORDER BY created_at DESC", "camp").join("\n");
    expect(detail).toContain("idx_conversions_campaign_created");
    expect(detail).not.toContain("TEMP B-TREE");
  });

  it("旧单列 campaign 索引已删除（避免重复写放大）", () => {
    const rows = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN (?, ?)")
      .all("idx_conversions_campaign", "idx_conversions_campaign_created");
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["idx_conversions_campaign_created"]);
  });
});

describe("对象列表索引", () => {
  for (const name of ENTITY_NAMES) {
    it(`${name} 列表命中 created_at 索引，无 TEMP B-TREE`, () => {
      const q = listEntity(ENTITIES[name], 100, 0);
      const detail = plan(q.sql, ...q.params).join("\n");
      // #60/#78：0022 收缩换名后活表索引带 _int 后缀（0020 影子期避让旧表索引名）——
      // 精确断言后缀，防子串误绿（idx_x_created 会误匹配 idx_x_created_int）。
      expect(detail).toMatch(new RegExp(`idx_${name}_created(_int)?\\b`));
      expect(detail).not.toContain("TEMP B-TREE");
      expect(detail).not.toMatch(new RegExp(`^SCAN ${name}$`, "m"));
    });
  }
});

describe("schema_version", () => {
  it("迁移链最终 schema_version == 1.71.0（0085 rum_vitals_hourly）", () => {
    const row = db.raw.prepare("SELECT value FROM app_meta WHERE key='schema_version'").get() as { value: string };
    expect(row.value).toBe("1.71.0");
    // 0085：CF RUM 与 Phase 2 探针小时物化表（expand-only 新表）。
    const rumTable = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rum_vitals_hourly'")
      .get();
    expect(rumTable).toBeTruthy();
    const rumCols = (db.raw.prepare("PRAGMA table_info(rum_vitals_hourly)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(rumCols).toEqual([
      "hour_utc",
      "source_kind",
      "request_host",
      "request_path",
      "campaign_id",
      "landing_id",
      "country",
      "device",
      "browser",
      "samples",
      "ttfb_p50_ms",
      "ttfb_p75_ms",
      "lcp_p75_ms",
      "cls_p75",
      "inp_p75_ms",
      "fcp_p75_ms",
      "updated_at",
    ]);
    const rumIndexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='rum_vitals_hourly'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(rumIndexes).toEqual(
      expect.arrayContaining([
        "idx_rum_vitals_hour_campaign",
        "idx_rum_vitals_hour_landing",
        "idx_rum_vitals_hour_host",
      ]),
    );
    // 0084：IP 信誉索引 D1 窄表（PK = generation+family+bucket，expand-only 新表）。
    const ipBuckets = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ip_index_buckets'")
      .get();
    expect(ipBuckets).toBeTruthy();
    const ipBucketCols = (
      db.raw.prepare("PRAGMA table_info(ip_index_buckets)").all() as Array<{ name: string; pk: number }>
    ).map((c) => c.name);
    expect(ipBucketCols).toEqual(["generation", "family", "bucket", "payload"]);
    expect(
      db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ip_db_state'").get(),
    ).toBeTruthy();
    const flows = db.raw.prepare("PRAGMA table_info(flows)").all() as Array<{ name: string }>;
    expect(flows.map((column) => column.name)).toContain("custom_bot_ua_patterns");
    expect(
      db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='exported_reports'").get(),
    ).toBeTruthy();
    for (const name of ENTITY_NAMES) {
      const cols = db.raw.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>;
      expect(cols.map((c) => c.name)).toContain("archived_at");
    }
    // 0017：sources 补 status 列（对齐 networks）
    const srcCols = db.raw.prepare("PRAGMA table_info(sources)").all() as Array<{ name: string }>;
    expect(srcCols.map((c) => c.name)).toContain("status");
    // 0018：groups 表 + sources/networks 的 group_name
    expect(db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='groups'").get()).toBeTruthy();
    const netCols = db.raw.prepare("PRAGMA table_info(networks)").all() as Array<{ name: string }>;
    expect(srcCols.map((c) => c.name)).toContain("group_name");
    expect(netCols.map((c) => c.name)).toContain("group_name");
    // #60：对象表主键 = INTEGER 自增（0020 重置重建）；引用列保持 TEXT。
    const offerCols = db.raw.prepare("PRAGMA table_info(offers)").all() as Array<{
      name: string;
      type: string;
      pk: number;
    }>;
    const idCol = offerCols.find((c) => c.name === "id");
    expect(idCol?.type).toBe("INTEGER");
    expect(idCol?.pk).toBe(1);
    const netIdCol = (
      db.raw.prepare("PRAGMA table_info(networks)").all() as Array<{ name: string; type: string }>
    ).find((c) => c.name === "default_offer_id");
    expect(netIdCol).toBeUndefined();
    const campCols = db.raw.prepare("PRAGMA table_info(campaigns)").all() as Array<{ name: string; type: string }>;
    expect(campCols.find((c) => c.name === "default_offer_id")?.type).toBe("TEXT");
    // #71：campaigns 三开关列（Code settings）。
    for (const col of ["send_se_referrer", "use_title_as_keyword", "send_query_params"]) {
      const colDef = campCols.find((c) => c.name === col);
      expect(colDef, `campaigns.${col} 列应存在`).toBeTruthy();
      expect(colDef?.type).toBe("INTEGER");
    }
  });

  it("conversions 具备 currency/cost/is_unique/conversion_type 及 0081 多币种/作用域列", () => {
    const cols = (db.raw.prepare("PRAGMA table_info(conversions)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(
      expect.arrayContaining([
        "currency",
        "cost",
        "is_unique",
        "conversion_type",
        "account_currency",
        "revenue_account",
        "payout_account",
        "network_scope",
      ]),
    );
    expect(db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='fx_rates'").get()).toBeTruthy();
  });

  it("campaigns 具备 default_source_id 与黑名单列", () => {
    const cols = (db.raw.prepare("PRAGMA table_info(campaigns)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(
      expect.arrayContaining(["default_source_id", "blacklist", "whitelist", "list_mode", "block_redirect"]),
    );
  });

  it("flows 具备 state/filters/weight/position 列", () => {
    const cols = (db.raw.prepare("PRAGMA table_info(flows)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["state", "filters", "weight", "position"]));
  });

  it("#104-S2/S3 flows 具备 direct_url 与 action_type/action_payload 列", () => {
    const cols = (db.raw.prepare("PRAGMA table_info(flows)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["direct_url", "action_type", "action_payload"]));
  });
});
