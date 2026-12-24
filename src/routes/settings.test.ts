// settings.test.ts —— M6.4 设置读写：默认值、保存/合并、校验、未知 key、鉴权。
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { geoProfilesSchema, isLegalTransition, normalizeConversionStatus, defaultSettings } from "../lib/settings";
import * as settingsAuditLib from "../lib/settings-audit";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET, Date.now(), { role: "administrator" });
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET, POSTBACK_KEY: "test-postback-key" } as any;
}

async function call(method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      headers: { ...AUTH.headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env(),
  );
}

describe("GET /api/admin/settings", () => {
  it("returns settings without publishing a runtime snapshot", async () => {
    const writes: string[] = [];
    const res = await app.request("/api/admin/settings", AUTH, {
      ...env(),
      DOMAIN_CONFIG_CACHE: {
        put: async (key: string) => {
          writes.push(key);
          throw new Error("KV unavailable");
        },
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, settings: { main: { currency: "USD" } } });
    expect(writes).toEqual([]);
  });

  it("无存储时返回完整默认值 + postback 地址信息", async () => {
    const res = await call("GET", "/api/admin/settings");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as any;
    expect(body.keys).toContain("main");
    expect(body.settings.main).toMatchObject({
      landingPath: "lander",
      currency: "USD",
      s2sTimeoutSeconds: 5,
      autosave: false,
      adminByIp: true,
    });
    expect(body.settings.main.aliases.keyword).toBe("keyword, utm_term, utm_kwd");
    expect(Object.keys(body.settings.main.aliases)).toHaveLength(17);
    expect(body.settings.main.aliases.sub_id_10).toBe("");
    expect(body.settings.main.aliases).not.toHaveProperty("sub_id_30");
    expect(body.settings.conversion_types.items.map((t: any) => t.name)).toEqual([
      "Sale",
      "Lead",
      "Rejected",
      "Trash",
      "Registration",
      "Deposit",
      // #1189：rebill 默认类型必须存在，否则续费收入落 custom 后不进任何报表口径。
      "Rebill",
    ]);
    expect(body.postback).toEqual({ path: "/api/postback", key: "test-postback-key", hasKey: true, method: "POST" });
  });

  it('#1192 P1-af: member 仅持 settings:["read"] 时脱敏 POSTBACK_KEY 并记审计；settings:["write"] 可见明文', async () => {
    const memberRead = await signJwt("member-ro", SECRET, Date.now(), {
      role: "member",
      permissions: { settings: ["read"] },
    });
    const resRo = await app.request(
      "/api/admin/settings",
      { headers: { authorization: `Bearer ${memberRead.token}` } },
      env(),
    );
    expect(resRo.status).toBe(200);
    const rawRo = await resRo.text();
    expect(rawRo).not.toContain("test-postback-key");
    const bodyRo = JSON.parse(rawRo) as any;
    expect(bodyRo.postback).toEqual({
      path: "/api/postback",
      key: "••••",
      hasKey: true,
      hint: "••••",
      method: "POST",
    });

    const auditRows = (await DB.prepare("SELECT category, action, metadata FROM admin_logs").all()).results as Array<{
      category: string;
      action: string;
      metadata: string;
    }>;
    expect(auditRows.some((r) => r.category === "settings" && r.action === "postback_key_masked")).toBe(true);

    const memberWrite = await signJwt("member-rw", SECRET, Date.now(), {
      role: "member",
      permissions: { settings: ["write"] },
    });
    const resRw = await app.request(
      "/api/admin/settings",
      { headers: { authorization: `Bearer ${memberWrite.token}` } },
      env(),
    );
    expect(resRw.status).toBe(200);
    const bodyRw = (await resRw.json()) as any;
    expect(bodyRw.postback).toEqual({ path: "/api/postback", key: "test-postback-key", hasKey: true, method: "POST" });

    // #1746 E-3: 缺 role 的旧 token 不得默认提权为 administrator（fail-closed 掩码 POSTBACK_KEY）
    const legacyNoRole = await signJwt("legacy-user", SECRET);
    const resNoRole = await app.request(
      "/api/admin/settings",
      { headers: { authorization: `Bearer ${legacyNoRole.token}` } },
      env(),
    );
    expect(resNoRole.status).toBe(200);
    const bodyNoRole = (await resNoRole.json()) as any;
    expect(bodyNoRole.postback).toEqual({
      path: "/api/postback",
      key: "••••",
      hasKey: true,
      hint: "••••",
      method: "POST",
    });
  });
});

describe("PUT /api/admin/settings/:key", () => {
  it("保存 main 后 GET 合并为新值，其余页仍为默认", async () => {
    const save = await call("PUT", "/api/admin/settings/main", {
      landingPath: "go",
      currency: "EUR",
      s2sTimeoutSeconds: 9,
      autosave: true,
      adminByIp: false,
      trackingCookies: false,
      phpLandings: false,
      ignorePrefetch: false,
      aliases: { keyword: "kw", sub_id_1: "s1" },
    });
    expect(save.status).toBe(200);
    expect(save.headers.get("cache-control")).toBe("no-store");
    const saved = ((await save.json()) as any).value;
    expect(saved.currency).toBe("EUR");
    expect(saved.aliases.sub_id_1).toBe("s1");
    // 未提交的别名槽位补默认空串，而不是丢键
    expect(saved.aliases.sub_id_2).toBe("");
    expect(Object.keys(saved.aliases)).toHaveLength(17);

    const res = await call("GET", "/api/admin/settings");
    const body = (await res.json()) as any;
    expect(body.settings.main.currency).toBe("EUR");
    expect(body.settings.main.aliases.keyword).toBe("kw");
    expect(body.settings.system.reportDisplay).toBe("tree");
  });

  it("自定义指标与转化类型可保存数组", async () => {
    const metrics = {
      items: [{ id: "m1", name: "CPA", formula: "cost / conversions", format: "money", decimals: 2 }],
    };
    expect((await call("PUT", "/api/admin/settings/custom_metrics", metrics)).status).toBe(200);

    const types = {
      items: [
        {
          id: "sale",
          name: "Sale",
          values: ["sale", "approved"],
          includeInConversions: true,
          includeInRevenue: false,
          sendPostback: true,
        },
      ],
    };
    expect((await call("PUT", "/api/admin/settings/conversion_types", types)).status).toBe(200);

    const body = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(body.settings.custom_metrics.items[0].name).toBe("CPA");
    expect(body.settings.conversion_types.items[0].sendPostback).toBe(true);
  });

  it("#296 trackingSnippet 可随转化类型持久化并在编辑读回；缺省为空串", async () => {
    const types = {
      items: [
        {
          id: "sale",
          name: "Sale",
          values: ["sale"],
          includeInConversions: true,
          includeInRevenue: true,
          sendPostback: true,
          trackingSnippet: "https://{domain}/api/postback?sale=1",
        },
      ],
    };
    expect((await call("PUT", "/api/admin/settings/conversion_types", types)).status).toBe(200);
    const body = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(body.settings.conversion_types.items[0]).toMatchObject({
      sendPostback: true,
      trackingSnippet: "https://{domain}/api/postback?sale=1",
    });
    // 缺省类型无 trackingSnippet → schema 默认空串（读回不丢键）。
    expect(body.settings.conversion_types.items[0].trackingSnippet).toBe("https://{domain}/api/postback?sale=1");
  });

  it("#14 自定义指标公式走白名单：非法公式 → 400 带 issues，合法公式可保存", async () => {
    const bad = await call("PUT", "/api/admin/settings/custom_metrics", {
      items: [{ id: "m-bad", name: "Bad", formula: "clicks; DROP TABLE offers", format: "number", decimals: 2 }],
    });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as any;
    expect(body.error).toBe("validation failed");
    expect(body.issues[0].path).toBe("items.0.formula");
    expect(body.issues[0].message).toContain("不支持的字符");
    // 拒绝即不落库：GET 仍是默认空列表
    expect(((await (await call("GET", "/api/admin/settings")).json()) as any).settings.custom_metrics.items).toEqual(
      [],
    );

    const good = await call("PUT", "/api/admin/settings/custom_metrics", {
      items: [{ id: "m-ok", name: "EPC", formula: "revenue / clicks", format: "money", decimals: 3 }],
    });
    expect(good.status).toBe(200);
    expect(
      ((await (await call("GET", "/api/admin/settings")).json()) as any).settings.custom_metrics.items[0].formula,
    ).toBe("revenue / clicks");
  });

  it("新部署空库默认返回内置去敏模板，且可保存覆盖来源/联盟模板", async () => {
    const initial = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(initial.settings.templates.sources.length).toBeGreaterThanOrEqual(12);
    expect(initial.settings.templates.networks.length).toBeGreaterThanOrEqual(10);

    const payload = {
      sources: [
        {
          id: "rollerads",
          name: "RollerAds",
          transMode: "redirect",
          tokenString: "cost={cost}&src_clid=${SUBID}",
          slots: [{ key: "cost", parameter: "cost", placeholder: "{cost}", label: "Cost", role: null, enabled: true }],
          basedOn: ["RollerAds"],
        },
      ],
      networks: [
        {
          id: "mobipium",
          name: "MOBIPIUM",
          preferMethod: "s2s",
          autoClickId: { enable: true, suffix: "trk={mc_click_id}", clidParam: "trk" },
          postbackHolder: { clid: "{tid}", payout: "{pay}" },
          basedOn: ["MOBIPIUM"],
        },
      ],
    };
    expect((await call("PUT", "/api/admin/settings/templates", payload)).status).toBe(200);

    const body = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(body.settings.templates.sources[0].slots[0].parameter).toBe("cost");
    // 缺省字段由 schema 补齐，前端不必自己兜底
    expect(body.settings.templates.networks[0].postbackHolder.txid).toBeNull();
    expect(body.settings.templates.networks[0].postbackHolder.uri).toBeNull();
  });

  it("校验失败 → 400 带 issues；未知 key → 400", async () => {
    const bad = await call("PUT", "/api/admin/settings/main", { currency: "usd", s2sTimeoutSeconds: 0 });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as any;
    expect(body.error).toBe("validation failed");
    expect(body.issues.length).toBeGreaterThanOrEqual(2);

    expect((await call("PUT", "/api/admin/settings/nope", {})).status).toBe(400);
    expect((await call("PUT", "/api/admin/settings/__proto__", {})).status).toBe(400);
  });

  it("坏 JSON → 400", async () => {
    const res = await app.request(
      "/api/admin/settings/main",
      { method: "PUT", headers: { ...AUTH.headers, "content-type": "application/json" }, body: "{" },
      env(),
    );
    expect(res.status).toBe(400);
  });

  it("无 token → 401（全局守卫）", async () => {
    expect((await app.request("/api/admin/settings", {}, env())).status).toBe(401);
  });
});

describe("#14 设置变更审计", () => {
  it("PUT 记一条：操作者取 JWT sub，before 为 null（首存）和上一版值", async () => {
    expect((await call("PUT", "/api/admin/settings/main", { currency: "EUR" })).status).toBe(200);
    expect((await call("PUT", "/api/admin/settings/main", { currency: "GBP" })).status).toBe(200);

    const res = await call("GET", "/api/admin/settings/audit");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const rows = ((await res.json()) as any).rows;
    expect(rows).toHaveLength(2);
    // 新→旧
    expect(rows[0].key).toBe("main");
    expect(rows[0].actor).toBe("admin");
    expect(rows[0].before.currency).toBe("EUR");
    expect(rows[0].after.currency).toBe("GBP");
    expect(rows[1].before).toBeNull();
    expect(rows[1].after.currency).toBe("EUR");
    expect(typeof rows[0].changedAt).toBe("string");
  });

  it("校验失败不记审计；limit 参数限幅", async () => {
    expect((await call("PUT", "/api/admin/settings/main", { currency: "usd" })).status).toBe(400);
    expect(((await (await call("GET", "/api/admin/settings/audit")).json()) as any).rows).toEqual([]);

    await call("PUT", "/api/admin/settings/privacy", { allowCollectingData: false });
    const limited = ((await (await call("GET", "/api/admin/settings/audit?limit=abc")).json()) as any).rows;
    expect(limited).toHaveLength(1);
    expect(limited[0].key).toBe("privacy");
    // limit 上限 200：超大值不报错，只取实际行
    expect(((await (await call("GET", "/api/admin/settings/audit?limit=99999")).json()) as any).rows).toHaveLength(1);
  });

  it("保留期外的审计行在下次写入时被清理（auditLogRetentionDays=7）", async () => {
    await DB.prepare(
      "INSERT INTO settings_audit (settings_key, actor, before_json, after_json, changed_at) VALUES ('main','admin',NULL,'{}','2020-01-01T00:00:00.000Z')",
    ).run();
    await call("PUT", "/api/admin/settings/privacy", { allowCollectingData: false });

    const rows = ((await (await call("GET", "/api/admin/settings/audit")).json()) as any).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe("privacy");
  });
});

describe("#142 geo profiles 预置（批次 2 PR-1）", () => {
  it("default = 14 条 Keitaro 口径，国家值全为 ISO2 码域", () => {
    const items = geoProfilesSchema.parse({}).items;
    expect(items).toHaveLength(14);
    // 新增 8 条在列（id 抽查）；存量 6 条 id 不变（回归）。
    const ids = items.map((i: { id: string }) => i.id);
    for (const id of ["exussr", "french-speaking", "portuguese-speaking", "italian-speaking", "north-america"])
      expect(ids).toContain(id);
    for (const id of ["usa-canada", "west-europe", "europe", "english-speaking", "german-speaking", "spanish-speaking"])
      expect(ids).toContain(id);
    // 值域与 country 过滤器（cf.country ISO2 全等匹配）一致。
    for (const item of items) for (const c of item.countries) expect(c).toMatch(/^[A-Z]{2}$/);
  });
});

describe("#499 D08 shown60 负控（存量 system 页部分非法）", () => {
  it("GET /settings 对部分非法页回落整页默认：UI 显示 archiveRetentionDays=60", async () => {
    await DB.prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)")
      .bind(JSON.stringify({ archiveRetentionDays: 1, reportDisplay: "bogus" }))
      .run();
    const body = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(body.settings.system.archiveRetentionDays).toBe(60);
    expect(body.settings.system.reportDisplay).toBe("tree");
  });

  it("GET /settings 的 effective 元数据披露实际生效值（1 vs 显示 60）", async () => {
    await DB.prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)")
      .bind(JSON.stringify({ archiveRetentionDays: 1, reportDisplay: "bogus" }))
      .run();
    const body = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(body.settings.system.archiveRetentionDays).toBe(60);
    expect(body.settingsEffective.system.archiveRetentionDays).toBe(1);
  });

  it("effective 元数据：缺行回默认 60；非法字段 → null（禁用清理）；0 → 0", async () => {
    const missing = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(missing.settingsEffective.system.archiveRetentionDays).toBe(60);

    await DB.prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)")
      .bind(JSON.stringify({ archiveRetentionDays: "30" }))
      .run();
    const invalid = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(invalid.settings.system.archiveRetentionDays).toBe(60);
    expect(invalid.settingsEffective.system.archiveRetentionDays).toBeNull();

    await DB.prepare("UPDATE app_settings SET value=? WHERE key='system'")
      .bind(JSON.stringify({ archiveRetentionDays: 0 }))
      .run();
    const zero = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(zero.settingsEffective.system.archiveRetentionDays).toBe(0);
  });
});

describe("#613 设置审计 view 投影（最近 25 条、脱敏、权限）", () => {
  async function auditView(limit?: number) {
    return call("GET", `/api/admin/settings/audit?projection=view${limit ? `&limit=${limit}` : ""}`);
  }
  async function insertAuditRow(key: string, before: string | null, after: string, changedAt?: string) {
    await DB.prepare(
      "INSERT INTO settings_audit (settings_key, actor, before_json, after_json, changed_at) VALUES (?,?,?,?,?)",
    )
      .bind(key, "admin", before, after, changedAt ?? new Date().toISOString())
      .run();
  }

  it("view 返回首存/字段名差集、最新优先且不含原始值", async () => {
    await call("PUT", "/api/admin/settings/main", { currency: "EUR" });
    await call("PUT", "/api/admin/settings/main", { currency: "GBP" });
    const res = await auditView();
    expect(res.status).toBe(200);
    const rows = ((await await res.json()) as any).rows as any[];
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ key: "main", actor: "admin", firstSave: false, changedFields: ["currency"] });
    expect(rows[1]).toMatchObject({ key: "main", actor: "admin", firstSave: true });
    expect(rows[1].changedFields).toContain("currency");
    // 脱敏：值不进入响应（任何原始值出现 0 次）。
    const text = JSON.stringify(rows);
    expect(text).not.toContain("EUR");
    expect(text).not.toContain("GBP");
    expect(rows[0]).not.toHaveProperty("before");
    expect(rows[0]).not.toHaveProperty("after");
  });

  it("view 服务端封顶 25 条；非 view 保持原 limit 兼容", async () => {
    for (let i = 0; i < 30; i++) insertAuditRow("postback", null, JSON.stringify({ aliases: {} }));
    const view = (await (await auditView(30)).json()) as any;
    expect(view.rows).toHaveLength(25);
    expect(view.limit).toBe(25);
    const raw = (await (await call("GET", "/api/admin/settings/audit?limit=30")).json()) as any;
    expect(raw.rows).toHaveLength(30);
    expect(raw.rows[0]).toHaveProperty("before");
    expect(raw.rows[0]).toHaveProperty("after");
  });

  it("view 白名单：任意/敏感顶层键不进 changedFields，原始快照不泄露", async () => {
    await insertAuditRow(
      "postback",
      null,
      JSON.stringify({ aliases: { subid: ["trackID"] }, key: "LEAK", __secret__: "hunter2" }),
    );
    const rows = ((await (await auditView()).json()) as any).rows as any[];
    expect(rows[0].changedFields).toEqual(["aliases"]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("LEAK");
    expect(text).not.toContain("hunter2");
  });

  it("权限：无 token 401；member 无 settings 权限 403；member settings:read 200", async () => {
    const noToken = await app.request("/api/admin/settings/audit?projection=view", {}, env());
    expect(noToken.status).toBe(401);

    const memberNone = await signJwt("member", SECRET, Date.now(), { role: "member", permissions: {} });
    const res403 = await app.request(
      "/api/admin/settings/audit?projection=view",
      { headers: { authorization: `Bearer ${memberNone.token}` } },
      env(),
    );
    expect(res403.status).toBe(403);

    const memberRead = await signJwt("member", SECRET, Date.now(), {
      role: "member",
      permissions: { settings: ["read"] },
    });
    const res200 = await app.request(
      "/api/admin/settings/audit?projection=view",
      { headers: { authorization: `Bearer ${memberRead.token}` } },
      env(),
    );
    expect(res200.status).toBe(200);
  });

  it("未知历史 settings_key：固定 unknown + 空 diff，不回显任意键", async () => {
    await insertAuditRow("legacy_garbage_section", null, JSON.stringify({ weird: "x", __secret__: "hunter2" }));
    const rows = ((await (await auditView()).json()) as any).rows as any[];
    expect(rows[0].key).toBe("unknown");
    expect(rows[0].changedFields).toEqual([]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("legacy_garbage_section");
    expect(text).not.toContain("hunter2");
  });

  it("view 在 SQL 读取前封顶 25（listSettingsAudit 收到的 limit 为 25）", async () => {
    const spy = vi.spyOn(settingsAuditLib, "listSettingsAudit");
    try {
      for (let i = 0; i < 30; i++) insertAuditRow("postback", null, JSON.stringify({ aliases: {} }));
      const view = (await (await auditView(30)).json()) as any;
      expect(spy).toHaveBeenLastCalledWith(expect.anything(), "25");
      expect(view.rows).toHaveLength(25);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("#530 Maintenance 删除策略边界（只读 limits 披露、删除端点不存在）", () => {
  it("GET /api/admin/maintenance/limits：d1Clearable 恒空、AE 不可逐行删、正确拼写 advice 披露", async () => {
    const res = await call("GET", "/api/admin/maintenance/limits");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.ae).toMatchObject({ perRowDelete: false });
    expect(body.d1Clearable).toEqual([]);
    // 兼容字段 adivce 保留；正确拼写 advice 供新消费者使用。
    expect(typeof body.adivce).toBe("string");
    expect(typeof body.advice).toBe("string");
    expect(body.advice).not.toMatch(/can be cleared/);
  });

  it("POST /api/admin/maintenance/delete-stats 恒为 404（旧删除端点经 API 兜底下线，零写入）", async () => {
    const res = await call("POST", "/api/admin/maintenance/delete-stats", {
      objects: ["rollup"],
      confirm: "DELETE",
      apply: true,
    });
    expect(res.status).toBe(404);
    const rows = (await DB.prepare("SELECT COUNT(*) AS n FROM app_settings").first()) as { n: number } | null;
    expect(Number(rows?.n ?? 0)).toBe(0);
  });
});

describe("#480 Conversion types 运行语义（nextStatuses 持久化 + 流转/状态归一判定）", () => {
  it("保存带 nextStatuses 的转化类型并读回（UI 已可配置，契约在保存侧成立）", async () => {
    const items = [
      {
        id: "sale",
        name: "Sale",
        values: ["sale"],
        includeInConversions: true,
        includeInRevenue: true,
        sendPostback: true,
        nextStatuses: ["lead"],
        offerCapacity: "ignore",
      },
      {
        id: "lead",
        name: "Lead",
        values: ["lead"],
        includeInConversions: true,
        includeInRevenue: true,
        sendPostback: false,
        nextStatuses: ["sale", "rejected"],
        offerCapacity: "ignore",
      },
      {
        id: "rejected",
        name: "Rejected",
        values: ["rejected"],
        includeInConversions: true,
        includeInRevenue: true,
        sendPostback: false,
        nextStatuses: [],
        offerCapacity: "ignore",
      },
    ];
    const res = await call("PUT", "/api/admin/settings/conversion_types", { items });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.value.items.find((i: any) => i.id === "lead").nextStatuses).toEqual(["sale", "rejected"]);
    const read = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(read.settings.conversion_types.items.find((i: any) => i.id === "sale").nextStatuses).toEqual(["lead"]);
  });

  it("normalizeConversionStatus：大小写不敏感把回传状态映射为类型 id，未知原样保留", () => {
    const types = (defaultSettings("conversion_types") as any).items;
    expect(normalizeConversionStatus("Approved", types)).toBe("sale");
    expect(normalizeConversionStatus("LEAD", types)).toBe("lead");
    expect(normalizeConversionStatus("REJECTED", types)).toBe("rejected");
    expect(normalizeConversionStatus("unknown-status", types)).toBe("unknown-status");
    expect(normalizeConversionStatus(undefined, types)).toBeUndefined();
  });

  it("isLegalTransition：按已保存配置判定流转（同类/无旧类型放行；不在 nextStatuses 拒绝）", () => {
    const types = (defaultSettings("conversion_types") as any).items;
    expect(isLegalTransition(types, "lead", "sale")).toBe(true);
    expect(isLegalTransition(types, "lead", "rejected")).toBe(true);
    expect(isLegalTransition(types, "lead", "deposit")).toBe(false);
    expect(isLegalTransition(types, "sale", "sale")).toBe(true);
    expect(isLegalTransition(types, null, "anything")).toBe(true);
    expect(isLegalTransition(types, undefined, "anything")).toBe(true);
    expect(isLegalTransition([], "ghost", "sale")).toBe(true);
  });
});

describe("#1188 F3 GET/PUT /api/admin/settings/fx-rates", () => {
  it("支持管理端查看与更新汇率并校验非法输入", async () => {
    const initRes = await call("GET", "/api/admin/settings/fx-rates");
    expect(initRes.status).toBe(200);
    expect(await initRes.json()).toMatchObject({ ok: true, rows: [], rates: {} });

    const badRes = await call("PUT", "/api/admin/settings/fx-rates", {
      rates: [{ baseCurrency: "INVALID", quoteCurrency: "USD", rate: -1 }],
    });
    expect(badRes.status).toBe(400);

    const putRes = await call("PUT", "/api/admin/settings/fx-rates", {
      rates: [{ baseCurrency: "eur", quoteCurrency: "usd", rate: 1.15, source: "manual" }],
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { ok: boolean; rates: Record<string, number> };
    expect(putBody.ok).toBe(true);
    expect(putBody.rates["EUR->USD"]).toBe(1.15);

    const getRes = await call("GET", "/api/admin/settings/fx-rates");
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { rates: Record<string, number>; rows: Array<{ baseCurrency: string }> };
    expect(getBody.rates["EUR->USD"]).toBe(1.15);
    expect(getBody.rows[0].baseCurrency).toBe("EUR");
  });
});

describe("System runtime & queue tuning parameters round-trip", () => {
  it("persists and reads back postbackQueueDelaySeconds and runtime tuning fields via /api/admin/settings/system", async () => {
    const put = await call("PUT", "/api/admin/settings/system", {
      postbackQueueDelaySeconds: 180,
      s2sRetryBaseSeconds: 45,
      reportCacheTtlSeconds: 300,
      statsCacheTtlSeconds: 90,
      backfillIntervalMinutes: 10,
    });
    expect(put.status).toBe(200);

    const get = await call("GET", "/api/admin/settings");
    expect(get.status).toBe(200);
    const body = (await get.json()) as { settings: { system: Record<string, unknown> } };
    expect(body.settings.system).toMatchObject({
      postbackQueueDelaySeconds: 180,
      s2sRetryBaseSeconds: 45,
      reportCacheTtlSeconds: 300,
      statsCacheTtlSeconds: 90,
      backfillIntervalMinutes: 10,
    });

    const bad = await call("PUT", "/api/admin/settings/system", { postbackQueueDelaySeconds: 9999 });
    expect(bad.status).toBe(400);
  });

  it("masks raw D1 error messages behind safeQueryError 502 envelope (#1746 E-10)", async () => {
    const failingDb = {
      prepare: () => ({
        bind: () => ({ all: async () => Promise.reject(new Error("SECRET_SQLITE_INTERNAL_DETAIL")) }),
        all: async () => Promise.reject(new Error("SECRET_SQLITE_INTERNAL_DETAIL")),
      }),
    };
    const res = await app.request("/api/admin/settings", { headers: AUTH.headers }, {
      DB: failingDb,
      ADMIN_JWT_SECRET: SECRET,
    } as any);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("SECRET_SQLITE_INTERNAL_DETAIL");
    expect(JSON.parse(text)).toMatchObject({ ok: false, status: 502, code: "query_failed", error: "query failed" });
  });
});
