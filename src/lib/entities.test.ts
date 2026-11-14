// entities.test.ts —— 7 对象 schema 校验 + SQL 构造器（标识符白名单 / 值绑定）。
import { describe, it, expect } from "vitest";

import {
  ENTITIES,
  ENTITY_NAMES,
  archiveEntity,
  countEntityFiltered,
  getEntity,
  getEntityById,
  insertEntity,
  listArchived,
  listEntity,
  listEntityPaged,
  flowSchema,
  purgeAllArchived,
  purgeEntity,
  purgeExpired,
  restoreEntity,
  serializeEntityRow,
  serializeEntityRows,
  sortableColumns,
  updateEntity,
  campaignSchema,
  domainSchema,
  offerSchema,
  sourceSchema,
} from "./entities";

describe("entity registry", () => {
  it("8 个对象（含 #22 groups），表名与可写列固定", () => {
    expect(ENTITY_NAMES).toHaveLength(8);
    for (const name of ENTITY_NAMES) {
      const def = getEntity(name);
      expect(def).not.toBeNull();
      expect(def!.fields.length).toBeGreaterThan(0);
      expect(def!.fields).not.toContain("id");
    }
    expect(getEntity("nope")).toBeNull();
  });
});

describe("schemas", () => {
  it("offer 默认值 + 非法 URL/货币拒绝", () => {
    const ok = offerSchema.parse({ name: " Offer A ", url: "https://example.com/x" });
    expect(ok).toMatchObject({ name: "Offer A", currency: "USD", payout: 0, status: "active", notes: null });
    expect(offerSchema.safeParse({ name: "x", url: "javascript:alert(1)" }).success).toBe(false);
    expect(offerSchema.safeParse({ name: "x", url: "https://e.com", currency: "usd" }).success).toBe(false);
    expect(offerSchema.safeParse({ name: "x", url: "https://e.com", payout: -1 }).success).toBe(false);
  });

  it("domain hostname 小写归一 + 非法域名拒绝", () => {
    const ok = domainSchema.parse({ hostname: "P.ISUYEE.COM" });
    expect(ok.hostname).toBe("p.isuyee.com");
    expect(ok.is_primary).toBe(0);
    expect(domainSchema.safeParse({ hostname: "not a domain" }).success).toBe(false);
    expect(domainSchema.safeParse({ hostname: "localhost" }).success).toBe(false);
  });

  it("campaign 空引用归一为 null；source type 白名单", () => {
    expect(campaignSchema.parse({ name: "c" }).default_offer_id).toBeNull();
    expect(sourceSchema.parse({ name: "s" }).type).toBe("manual");
    expect(sourceSchema.safeParse({ name: "s", type: "ftp" }).success).toBe(false);
  });

  it("#295 source s2s_postback_statuses：合法 JSON 数组接受，缺省 null", () => {
    expect(sourceSchema.parse({ name: "s" }).s2s_postback_statuses).toBeNull();
    expect(sourceSchema.parse({ name: "s", s2s_postback_statuses: "" }).s2s_postback_statuses).toBe("");
    expect(sourceSchema.parse({ name: "s", s2s_postback_statuses: '["sale","new"]' }).s2s_postback_statuses).toBe(
      '["sale","new"]',
    );
  });

  it("#295 source s2s_postback_statuses：非法值拒绝（非 JSON/非数组/超 7 项/非枚举/非字符串项）", () => {
    const bad: unknown[] = [
      "{not-json",
      '{"sale":true}',
      JSON.stringify(["sale", "lead", "rejected", "trash", "registration", "deposit", "new", "sale"]),
      JSON.stringify(["confirmed"]), // 与 #72 行级口径一致：仅 7 项枚举
      JSON.stringify(["sale", 1]),
    ];
    for (const v of bad) {
      expect(sourceSchema.safeParse({ name: "s", s2s_postback_statuses: v }).success, String(v)).toBe(false);
    }
  });

  it("#293 offer country：合法 JSON 数组/空/NULL 接受（note-only 契约不变）", () => {
    expect(offerSchema.parse({ name: "o", url: "https://e.com" }).country).toBeNull();
    expect(offerSchema.parse({ name: "o", url: "https://e.com", country: "" }).country).toBe("");
    expect(offerSchema.parse({ name: "o", url: "https://e.com", country: '["US","DE"]' }).country).toBe('["US","DE"]');
  });

  it("#293 offer country：非法结构与非 2 字母码拒绝", () => {
    const bad: unknown[] = [
      "{not-json",
      '{"US":true}',
      JSON.stringify(["USA"]), // 非 alpha-2
      JSON.stringify(["U"]), // 长度不符
      JSON.stringify(["US", 1]), // 非字符串项
    ];
    for (const v of bad) {
      expect(offerSchema.safeParse({ name: "o", url: "https://e.com", country: v }).success, String(v)).toBe(false);
    }
  });

  it("#293 offer country：重复国家码拒绝（含大小写不敏感重复）", () => {
    expect(offerSchema.safeParse({ name: "o", url: "https://e.com", country: '["US","US"]' }).success).toBe(false);
    expect(offerSchema.safeParse({ name: "o", url: "https://e.com", country: '["US","us"]' }).success).toBe(false);
    expect(offerSchema.safeParse({ name: "o", url: "https://e.com", country: '["US","DE","FR"]' }).success).toBe(true);
  });

  it("#293 offer settings/values_json：重复键拒绝（错误信息指明行号）", () => {
    for (const field of ["settings", "values_json"] as const) {
      const dup = JSON.stringify([
        { name: "cap", value: "1" },
        { name: "other", value: "2" },
        { name: "cap", value: "3" },
      ]);
      const r = offerSchema.safeParse({ name: "o", url: "https://e.com", [field]: dup });
      expect(r.success, field).toBe(false);
      if (!r.success) {
        const msg = r.error.issues.map((i) => i.message).join("; ");
        expect(msg, field).toMatch(/row 3/);
        expect(msg, field).toContain("cap");
      }
    }
    // 无重复仍接受（存量结构不变）
    const ok = JSON.stringify([
      { name: "a", value: "1" },
      { name: "b", value: "2" },
    ]);
    expect(offerSchema.parse({ name: "o", url: "https://e.com", settings: ok }).settings).toBe(ok);
  });

  it("#293 sources fields 写链：INSERT/UPDATE 列含 s2s_postback_statuses（zod 接受即落列）", () => {
    const row = sourceSchema.parse({ name: "s", s2s_postback_statuses: '["sale"]' });
    const ins = insertEntity(ENTITIES.sources, "src-1", row);
    expect(ins.sql).toContain("s2s_postback_statuses");
    expect(ins.params).toContain('["sale"]');
    const upd = updateEntity(ENTITIES.sources, "src-1", row);
    expect(upd.sql).toContain("s2s_postback_statuses");
  });
});

describe("SQL builders", () => {
  const offers = ENTITIES.offers;

  it("INSERT 列 = id + 可写列，值全绑定", () => {
    const row = offerSchema.parse({ name: "o", url: "https://e.com", payout: 2.5 });
    const { sql, params } = insertEntity(offers, "offer-1", row);
    expect(sql).toBe(
      "INSERT INTO offers (id, name, url, currency, payout, status, group_name, network_id, offer_type, redirect_type, settings, values_json, country, payout_type, payout_upsell, payout_auto, conversion_cap_enabled, daily_cap, total_cap, conversion_timezone, alternative_offer_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    expect(params).toEqual([
      "offer-1",
      "o",
      "https://e.com",
      "USD",
      2.5,
      "active",
      null,
      null,
      "local",
      "302",
      null,
      null,
      // 0029 alignment defaults (country/payout_type/upsell/auto/cap fields/alt id)
      null,
      null,
      0,
      0,
      0,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("#60：insertEntity id=undefined → 省略 id 列（INTEGER AUTOINCREMENT 自增）", () => {
    const row = offerSchema.parse({ name: "o", url: "https://e.com" });
    const { sql, params } = insertEntity(offers, undefined, row);
    expect(sql).toBe(
      "INSERT INTO offers (name, url, currency, payout, status, group_name, network_id, offer_type, redirect_type, settings, values_json, country, payout_type, payout_upsell, payout_auto, conversion_cap_enabled, daily_cap, total_cap, conversion_timezone, alternative_offer_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    expect(params[0]).toBe("o");
    expect(params).toHaveLength(21);
  });

  it("#60：serializeEntityRow 将 number id 序列化为字符串（KV 守卫/前端契约）", () => {
    expect(serializeEntityRow({ id: 3, name: "n" })).toEqual({ id: "3", name: "n" });
    expect(serializeEntityRows([{ id: 1 }, { id: 2 }]).map((r) => r.id)).toEqual(["1", "2"]);
  });

  it("UPDATE 带 updated_at 刷新，WHERE id 绑定在末位", () => {
    const row = offerSchema.parse({ name: "o", url: "https://e.com" });
    const { sql, params } = updateEntity(offers, "offer-1", row);
    expect(sql).toContain("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    expect(sql.endsWith("WHERE id = ? AND archived_at IS NULL")).toBe(true);
    expect(params[params.length - 1]).toBe("offer-1");
  });

  it("LIST/GET 默认排除归档；归档/恢复/永久删除只动归档行", () => {
    expect(listEntity(offers, 10, 20).sql).toBe(
      "SELECT * FROM offers WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
    );
    expect(listEntity(offers, 10, 20).params).toEqual([10, 20]);
    expect(getEntityById(offers, "x").sql).toContain("WHERE id = ? AND archived_at IS NULL");

    expect(archiveEntity(offers, "x").sql).toContain("archived_at IS NULL");
    expect(restoreEntity(offers, "x").sql).toContain("archived_at IS NOT NULL");
    expect(purgeEntity(offers, "x").sql).toContain("archived_at IS NOT NULL");
    expect(listArchived(offers).sql).toContain("WHERE archived_at IS NOT NULL");
    expect(purgeExpired(offers, "2026-01-01").params).toEqual(["2026-01-01"]);
    expect(purgeAllArchived(offers).sql).not.toContain("?");
  });

  it("#24 分页查询：白名单列、搜索/状态过滤、总数同源", () => {
    const { offers: def, domains } = ENTITIES;
    expect(listEntityPaged(def, 25, 50).sql).toBe(
      "SELECT * FROM offers WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
    );
    expect(listEntityPaged(def, 25, 50).params).toEqual([25, 50]);

    const filtered = listEntityPaged(def, 25, 50, { search: "a", state: "paused" }, "name", "asc");
    expect(filtered.sql).toBe(
      "SELECT * FROM offers WHERE archived_at IS NULL AND instr(lower(name), lower(?)) > 0 AND status = ? ORDER BY name ASC, id DESC LIMIT ? OFFSET ?",
    );
    expect(filtered.params).toEqual(["a", "paused", 25, 50]);

    // domains 没有 name 列：搜索走 hostname；状态列仍是 status。
    expect(listEntityPaged(domains, 25, 0, { search: "x", state: "active" }, "hostname", "asc").sql).toContain(
      "instr(lower(hostname), lower(?)) > 0 AND status = ?",
    );

    expect(countEntityFiltered(def, { search: "a" })).toEqual({
      sql: "SELECT COUNT(*) AS n FROM offers WHERE archived_at IS NULL AND instr(lower(name), lower(?)) > 0",
      params: ["a"],
    });
    // sortableColumns = 审计列 + 可写列；排序标识符只允许来自这里。
    expect(sortableColumns(def)).toEqual(["id", "created_at", "updated_at", ...def.fields]);
  });
});

describe("#138 flowSchema：filters __negate + offer_selection（批次 2 PR-1）", () => {
  const base = { campaign_id: "c1", name: "f1" };

  it("filters 含 __negate（string[] 小写键）接受", () => {
    expect(flowSchema.safeParse({ ...base, filters: '{"__negate":["country"],"country":["US"]}' }).success).toBe(true);
  });

  it("__negate 项非小写键形态拒绝（与键白名单同 regex）", () => {
    expect(flowSchema.safeParse({ ...base, filters: '{"__negate":["NOT VALID"],"country":["US"]}' }).success).toBe(
      false,
    );
  });

  it("offer_selection 枚举：after_click 接受；缺省 before_click；界外拒绝", () => {
    expect(flowSchema.safeParse({ ...base, offer_selection: "after_click" }).success).toBe(true);
    expect(flowSchema.parse({ ...base }).offer_selection).toBe("before_click");
    expect(flowSchema.safeParse({ ...base, offer_selection: "junk" }).success).toBe(false);
  });

  it("#138 flows fields 写链：INSERT/UPDATE 列含 offer_selection（zod 接受即落列）", () => {
    const row = flowSchema.parse({ ...base, offer_selection: "after_click" });
    const ins = insertEntity(ENTITIES.flows, "f-1", row);
    expect(ins.sql).toContain("offer_selection");
    expect(ins.params).toContain("after_click");
    const upd = updateEntity(ENTITIES.flows, "f-1", row);
    expect(upd.sql).toContain("offer_selection");
  });
});
