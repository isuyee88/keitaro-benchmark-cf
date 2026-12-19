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
  landingSchema,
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

  // #293：重复键拒绝保存（而非 last-wins 静默丢配置，与 Keitaro 行为一致）；
  // settings/values_json 共用 jsonRows 校验，错误指明行号便于运营定位。
  it("offer settings/values_json 重复行名拒绝并指明行号", () => {
    const rows = JSON.stringify([
      { name: "cap", value: "a" },
      { name: "cap", value: "b" },
    ]);
    for (const key of ["settings", "values_json"] as const) {
      const parsed = offerSchema.safeParse({ name: "o", url: "https://e.com", [key]: rows });
      expect(parsed.success, key).toBe(false);
      if (!parsed.success) {
        expect(JSON.stringify(parsed.error.issues)).toContain(
          'duplicate row name at row 2: \\"cap\\" (first seen at row 1)',
        );
      }
    }
  });

  it("offer country 重复码拒绝（大小写不敏感）；无重复照常接受", () => {
    expect(offerSchema.safeParse({ name: "o", url: "https://e.com", country: '["US","DE"]' }).success).toBe(true);
    const bad = offerSchema.safeParse({ name: "o", url: "https://e.com", country: '["US","us"]' });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(JSON.stringify(bad.error.issues)).toContain("duplicate codes");
  });
});

describe("SQL builders", () => {
  const offers = ENTITIES.offers;

  it("INSERT 列 = id + 可写列，值全绑定", () => {
    const row = offerSchema.parse({ name: "o", url: "https://e.com", payout: 2.5 });
    const { sql, params } = insertEntity(offers, "offer-1", row);
    expect(sql).toBe(
      "INSERT INTO offers (id, name, url, currency, payout, status, group_name, network_id, offer_type, redirect_type, settings, values_json, country, payout_type, payout_upsell, payout_auto, conversion_cap_enabled, daily_cap, total_cap, conversion_timezone, alternative_offer_id, metadata_json, outbound_mode, hide_referer, probe_status_json, on_dead_link, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
      "direct",
      0,
      null,
      "pause_and_fallback",
      null,
    ]);
  });

  it("#60：insertEntity id=undefined → 省略 id 列（INTEGER AUTOINCREMENT 自增）", () => {
    const row = offerSchema.parse({ name: "o", url: "https://e.com" });
    const { sql, params } = insertEntity(offers, undefined, row);
    expect(sql).toBe(
      "INSERT INTO offers (name, url, currency, payout, status, group_name, network_id, offer_type, redirect_type, settings, values_json, country, payout_type, payout_upsell, payout_auto, conversion_cap_enabled, daily_cap, total_cap, conversion_timezone, alternative_offer_id, metadata_json, outbound_mode, hide_referer, probe_status_json, on_dead_link, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    expect(params[0]).toBe("o");
    expect(params).toHaveLength(26);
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

describe("#294 landingSchema：redirect 子类型/URL 与 action 子选项持久化合同", () => {
  const base = { name: "lp" };

  it("L07 redirect_type 默认 302，枚举接受 302/meta/js/double_meta/without_referrer", () => {
    expect(landingSchema.parse({ ...base, type: "redirect", url: "https://lp.example/" }).redirect_type).toBe("302");
    for (const rt of ["302", "meta", "js", "double_meta", "without_referrer"]) {
      expect(
        landingSchema.safeParse({ ...base, type: "redirect", url: "https://lp.example/", redirect_type: rt }).success,
      ).toBe(true);
    }
    expect(
      landingSchema.safeParse({ ...base, type: "redirect", url: "https://lp.example/", redirect_type: "301" }).success,
    ).toBe(false);
  });

  it("L08 redirect 必须给外链 HTTPS URL；相对/非 http(s)/tracker-proxy 拒绝", () => {
    expect(landingSchema.safeParse({ ...base, type: "redirect", url: "" }).success).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "redirect", url: "javascript:alert(1)" }).success).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "redirect", url: "/relative" }).success).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "redirect", url: "http://lp.example/" }).success).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "redirect", url: "http://localhost:8891/" }).success).toBe(true); // loopback http permitted
  });

  it("L08 redirect 与 preload Landing 须带有效外部 HTTPS URL；local/action 带 URL 拒绝", () => {
    expect(landingSchema.safeParse({ ...base, type: "local", url: "https://lp.example/" }).success).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "local" }).success).toBe(true);
    expect(landingSchema.safeParse({ ...base, type: "preload", url: "https://lp.example/" }).success).toBe(true);
    expect(landingSchema.safeParse({ ...base, type: "preload" }).success).toBe(false);
    expect(
      landingSchema.safeParse({ ...base, type: "preload", html: "<p>bad</p>", url: "https://lp.example/" }).success,
    ).toBe(false);
    // action 无 URL 但须选 action_type（L14）。
    expect(
      landingSchema.safeParse({ ...base, type: "action", url: "https://lp.example/", action_type: "do_nothing" })
        .success,
    ).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "action", action_type: "do_nothing" }).success).toBe(true);
  });

  it("L14 action 子选项复用 FLOW_ACTION_TYPES；type=action 必须选 action_type", () => {
    expect(landingSchema.safeParse({ ...base, type: "action" }).success).toBe(false);
    expect(landingSchema.safeParse({ ...base, type: "action", action_type: "do_nothing" }).success).toBe(true);
    expect(
      landingSchema.safeParse({ ...base, type: "action", action_type: "show_text", action_payload: "hi" }).success,
    ).toBe(true);
    expect(landingSchema.safeParse({ ...base, type: "action", action_type: "junk" }).success).toBe(false);
  });

  it("L14 只有 action Landing 可带 action_type；非 action 带 action 字段拒绝", () => {
    for (const type of ["local", "redirect", "preload"]) {
      expect(landingSchema.safeParse({ ...base, type, action_type: "do_nothing" }).success).toBe(false);
      expect(
        landingSchema.safeParse({ ...base, type: "redirect", url: "https://lp.example/", action_type: "x" }).success,
      ).toBe(false);
    }
  });

  it("L14 action_payload ≤64KB（UTF-8）", () => {
    const ok = landingSchema.parse({
      ...base,
      type: "action",
      action_type: "show_text",
      action_payload: "x".repeat(65536),
    });
    expect(ok.action_payload).toBe("x".repeat(65536));
    expect(
      landingSchema.safeParse({ ...base, type: "action", action_type: "show_text", action_payload: "中".repeat(40000) })
        .success,
    ).toBe(false); // 40000×3B=120KB > 64KB
  });

  it("L07/L14 landing 写链：INSERT/UPDATE 列含 redirect_type/url/action_type/action_payload", () => {
    const row = landingSchema.parse({ ...base, type: "redirect", url: "https://lp.example/", redirect_type: "meta" });
    const ins = insertEntity(ENTITIES.landings, "lp-1", row);
    expect(ins.sql).toContain("redirect_type");
    expect(ins.sql).toContain("url");
    const upd = updateEntity(ENTITIES.landings, "lp-1", row);
    expect(upd.sql).toContain("action_type");
    const act = landingSchema.parse({ ...base, type: "action", action_type: "show_text", action_payload: "hi" });
    const insAction = insertEntity(ENTITIES.landings, "lp-2", act);
    expect(insAction.sql).toContain("action_type");
    expect(insAction.sql).toContain("action_payload");
  });
});
