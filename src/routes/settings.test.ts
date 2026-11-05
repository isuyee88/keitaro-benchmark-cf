// settings.test.ts —— M6.4 设置读写：默认值、保存/合并、校验、未知 key、鉴权。
import { describe, it, expect, beforeAll, beforeEach } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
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
    env()
  );
}

describe("GET /api/admin/settings", () => {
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
    expect(Object.keys(body.settings.main.aliases)).toHaveLength(37);
    expect(body.settings.main.aliases.sub_id_30).toBe("");
    expect(body.settings.conversion_types.items.map((t: any) => t.name)).toEqual([
      "Sale",
      "Lead",
      "Rejected",
      "Trash",
      "Registration",
      "Deposit",
    ]);
    expect(body.postback).toEqual({ path: "/api/postback", key: "test-postback-key", method: "POST" });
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
    expect(Object.keys(saved.aliases)).toHaveLength(37);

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

  it("模板库默认为空并可保存来源/联盟模板", async () => {
    const initial = (await (await call("GET", "/api/admin/settings")).json()) as any;
    expect(initial.settings.templates).toEqual({ sources: [], networks: [] });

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
      env()
    );
    expect(res.status).toBe(400);
  });

  it("无 token → 401（全局守卫）", async () => {
    expect((await app.request("/api/admin/settings", {}, env())).status).toBe(401);
  });
});
