// admin.test.ts —— 7 对象 CRUD 在真实 SQLite（node:sqlite + 真 migration）上的闭环：
// 建 → 查 → 改 → 删 → 再查 404；唯一约束 409；zod 校验 400（T08 后端侧）。
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;
let KV: any;

function makeKv() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string, type?: string) => {
      const value = store.get(key);
      if (value == null) return null;
      return type === "json" ? JSON.parse(value) : value;
    }),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    __store: store,
  };
}

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
  KV = makeKv();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET, DOMAIN_CONFIG_CACHE: KV } as any;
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

const OFFER = { name: "Offer A", url: "https://example.com/a", payout: 12.5 };

describe("offers CRUD 闭环", () => {
  it("建 → 查 → 改 → 删 → 再查 404", async () => {
    const created = await call("POST", "/api/admin/offers", OFFER);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { row } = (await created.json()) as any;
    expect(row).toMatchObject({ name: "Offer A", currency: "USD", status: "active", notes: null });
    expect(typeof row.id).toBe("string");
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const list = await call("GET", "/api/admin/offers");
    const listBody = (await list.json()) as any;
    expect(listBody.rows).toHaveLength(1);
    expect(listBody.rows[0].id).toBe(row.id);

    const got = await call("GET", `/api/admin/offers/${row.id}`);
    expect(((await got.json()) as any).row.url).toBe("https://example.com/a");

    const updated = await call("PUT", `/api/admin/offers/${row.id}`, { ...OFFER, name: "Offer B", status: "paused" });
    expect(updated.status).toBe(200);
    const updatedRow = ((await updated.json()) as any).row;
    expect(updatedRow.name).toBe("Offer B");
    expect(updatedRow.status).toBe("paused");

    const del = await call("DELETE", `/api/admin/offers/${row.id}`);
    expect(del.status).toBe(200);
    expect(((await del.json()) as any).archived).toBe(true);

    expect((await call("GET", `/api/admin/offers/${row.id}`)).status).toBe(404);
    expect((await call("DELETE", `/api/admin/offers/${row.id}`)).status).toBe(404);
    expect((await call("PUT", `/api/admin/offers/${row.id}`, OFFER)).status).toBe(404);
  });

  it("校验失败 → 400 带 issues；URL 唯一冲突 → 409", async () => {
    const bad = await call("POST", "/api/admin/offers", { name: "", url: "ftp://x" });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as any;
    expect(body.error).toBe("validation failed");
    expect(body.issues.length).toBeGreaterThanOrEqual(2);

    expect((await call("POST", "/api/admin/offers", OFFER)).status).toBe(201);
    const dup = await call("POST", "/api/admin/offers", OFFER);
    expect(dup.status).toBe(409);
  });

  it("offers 写穿 DOMAIN_CONFIG_CACHE（TTL 1h），删除同步失效", async () => {
    const created = await call("POST", "/api/admin/offers", OFFER);
    const row = ((await created.json()) as any).row;
    expect(KV.put).toHaveBeenCalledWith(
      `offer:${row.id}`,
      expect.stringContaining('"url":"https://example.com/a"'),
      { expirationTtl: 3600 }
    );

    await call("PUT", `/api/admin/offers/${row.id}`, { ...OFFER, url: "https://example.com/b" });
    const stored = JSON.parse(KV.__store.get(`offer:${row.id}`));
    expect(stored).toMatchObject({ offerId: row.id, url: "https://example.com/b" });

    await call("DELETE", `/api/admin/offers/${row.id}`);
    expect(KV.delete).toHaveBeenCalledWith(`offer:${row.id}`);
    expect(KV.__store.has(`offer:${row.id}`)).toBe(false);
  });

  it("campaigns 默认 source 写穿 KV；归档后写墓碑（F2/F7 #7）", async () => {
    const created = await call("POST", "/api/admin/campaigns", { name: "C", default_source_id: "fb-ads" });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.default_source_id).toBe("fb-ads");
    expect(KV.put).toHaveBeenCalledWith(
      `campaign:${row.id}`,
      expect.stringContaining('"defaultSourceId":"fb-ads"'),
      { expirationTtl: 3600 }
    );

    await call("PUT", `/api/admin/campaigns/${row.id}`, { name: "C", default_source_id: null });
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({ campaignId: row.id, defaultSourceId: "" });

    await call("PUT", `/api/admin/campaigns/${row.id}`, { name: "C", default_source_id: "tt-ads" });
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({ campaignId: row.id, defaultSourceId: "tt-ads" });

    await call("DELETE", `/api/admin/campaigns/${row.id}`);
    // F7 #7：删除 = 归档，键保留为 state=archived 的墓碑（点击侧对缺失键 fail-open）。
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({ campaignId: row.id, state: "archived" });
  });

  it("campaigns 黑白名单校验并入 KV 快照（F7 #9）", async () => {
    const badIp = await call("POST", "/api/admin/campaigns", {
      name: "C",
      blacklist: JSON.stringify([{ type: "ip", value: "1.2.3.0/33" }]),
    });
    expect(badIp.status).toBe(400);
    expect(((await badIp.json()) as any).issues[0].path).toBe("blacklist");

    const badCountry = await call("POST", "/api/admin/campaigns", {
      name: "C",
      whitelist: JSON.stringify([{ type: "country", value: "USA" }]),
    });
    expect(badCountry.status).toBe(400);

    for (const block_redirect of ["javascript:alert(1)", "https://", "https:// /x"]) {
      const badRedirect = await call("POST", "/api/admin/campaigns", { name: "C", block_redirect });
      expect(badRedirect.status, block_redirect).toBe(400);
    }

    const created = await call("POST", "/api/admin/campaigns", {
      name: "C",
      blacklist: JSON.stringify([{ type: "ip", value: "1.2.3.0/24" }, { type: "country", value: "CN" }]),
      whitelist: JSON.stringify([{ type: "ua", value: "Googlebot" }]),
      list_mode: "whitelist",
      block_redirect: "https://blocked.example/x",
    });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({
      listMode: "whitelist",
      blacklist: [
        { type: "ip", value: "1.2.3.0/24" },
        { type: "country", value: "CN" },
      ],
      whitelist: [{ type: "ua", value: "Googlebot" }],
      blockRedirect: "https://blocked.example/x",
    });
  });

  it("flows 按 campaign 重建快照；删除后移除（F3）", async () => {
    const f = await call("POST", "/api/admin/flows", {
      name: "F1",
      campaign_id: "camp-x",
      offer_id: "o1",
      state: "active",
      weight: 30,
      filters: '{"country":["US"]}',
    });
    expect(f.status).toBe(201);
    const flow = ((await f.json()) as any).row;
    expect(flow.state).toBe("active");
    expect(flow.weight).toBe(30);
    const snapshot = JSON.parse(KV.__store.get("flows:camp-x"));
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({
      flowId: flow.id,
      campaignId: "camp-x",
      offerId: "o1",
      isDefault: false,
      state: "active",
      weight: 30,
      filters: '{"country":["US"]}',
    });

    await call("PUT", `/api/admin/flows/${flow.id}`, { name: "F1", campaign_id: "camp-x", offer_id: "o2", state: "inactive" });
    expect(JSON.parse(KV.__store.get("flows:camp-x"))[0]).toMatchObject({ offerId: "o2", state: "inactive" });

    await call("DELETE", `/api/admin/flows/${flow.id}`);
    expect(KV.__store.has("flows:camp-x")).toBe(false);
  });

  it("landings HTML 写穿 KV；清空后删除键（F3）", async () => {
    const l = await call("POST", "/api/admin/landings", { name: "L1", html: "<html>LP</html>" });
    const landing = ((await l.json()) as any).row;
    expect(KV.__store.get(`landing:${landing.id}`)).toBe("<html>LP</html>");

    await call("PUT", `/api/admin/landings/${landing.id}`, { name: "L1", html: "" });
    expect(KV.__store.has(`landing:${landing.id}`)).toBe(false);

    await call("PUT", `/api/admin/landings/${landing.id}`, { name: "L1", html: "<html>LP2</html>" });
    await call("DELETE", `/api/admin/landings/${landing.id}`);
    expect(KV.__store.has(`landing:${landing.id}`)).toBe(false);
  });
});

describe("全部 7 对象可建", () => {
  const PAYLOADS: Record<string, Record<string, unknown>> = {
    offers: { name: "o", url: "https://e.com/o" },
    campaigns: { name: "c" },
    flows: { name: "f", is_default: 1 },
    landings: { name: "l", type: "redirect" },
    sources: { name: "s", type: "cost_pull" },
    networks: { name: "n" },
    domains: { hostname: "P.Example.COM" },
  };

  for (const [name, payload] of Object.entries(PAYLOADS)) {
    it(`${name}: POST 201 + GET 列表含该行`, async () => {
      const created = await call("POST", `/api/admin/${name}`, payload);
      expect(created.status).toBe(201);
      const row = ((await created.json()) as any).row;
      const list = (await (await call("GET", `/api/admin/${name}`)).json()) as any;
      expect(list.rows.map((r: any) => r.id)).toContain(row.id);
    });
  }

  it("domains hostname 归一为小写 + 唯一冲突 409", async () => {
    const a = await call("POST", "/api/admin/domains", { hostname: "P.Example.COM" });
    expect(((await a.json()) as any).row.hostname).toBe("p.example.com");
    expect((await call("POST", "/api/admin/domains", { hostname: "p.example.com" })).status).toBe(409);
  });
});

describe("列表参数与鉴权", () => {
  it("limit 越界 → 400；offset 生效", async () => {
    expect((await call("GET", "/api/admin/offers?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/admin/offers?limit=201")).status).toBe(400);
    expect((await call("GET", "/api/admin/offers?offset=-1")).status).toBe(400);
    await call("POST", "/api/admin/offers", { name: "o1", url: "https://e.com/1" });
    await call("POST", "/api/admin/offers", { name: "o2", url: "https://e.com/2" });
    const page = (await (await call("GET", "/api/admin/offers?limit=1&offset=1")).json()) as any;
    expect(page.rows).toHaveLength(1);
  });

  it("无 token 的 CRUD 请求 → 401", async () => {
    const r = await app.request("/api/admin/offers", {}, env());
    expect(r.status).toBe(401);
  });
});
