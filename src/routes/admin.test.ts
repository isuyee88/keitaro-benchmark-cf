// admin.test.ts —— 7 对象 CRUD 在真实 SQLite（node:sqlite + 真 migration）上的闭环：
// 建 → 查 → 改 → 删 → 再查 404；唯一约束 409；zod 校验 400（T08 后端侧）。
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi, type MockInstance } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { sha256Hex } from "../lib/network-postback-key";
import { runDomainChecks } from "../lib/domain-check";
import { defaultRuntimeSettings, runtimeSettingsKey } from "../lib/runtime-settings";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { buildZip } from "../lib/testing/zip-fixture";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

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
  return { DB, ADMIN_JWT_SECRET: SECRET, DOMAIN_CONFIG_CACHE: KV, LANDING_PAGE_CACHE: KV } as any;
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

const OFFER = { name: "Offer A", url: "https://example.com/a", payout: 12.5 };

describe("#666 A2 Network 回传密钥管理", () => {
  async function newNetwork() {
    return ((await (await call("POST", "/api/admin/networks", { name: "net-key" })).json()) as any).row;
  }
  const stored = (id: string) =>
    DB.prepare("SELECT postback_key_hash, postback_key_prefix FROM networks WHERE id = ?").bind(id).first();

  it("生成密钥：明文只返回一次，库内只存摘要，读取接口不泄露摘要", async () => {
    const net = await newNetwork();
    const res = await call("POST", `/api/admin/networks/${net.id}/postback-key`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as any;
    expect(body.key).toMatch(/^[A-Za-z0-9]{10,24}$/);
    expect(body.prefix).toBe(body.key.slice(0, 8));
    const row = await stored(net.id);
    expect(row.postback_key_hash).toBe(await sha256Hex(body.key));
    expect(JSON.stringify(row)).not.toContain(body.key);
    const detail = (await (await call("GET", `/api/admin/networks/${net.id}`)).json()) as any;
    expect(detail.row.postback_key_prefix).toBe(body.prefix);
    expect(detail.row).not.toHaveProperty("postback_key_hash");
    const list = JSON.stringify(await (await call("GET", "/api/admin/networks")).json());
    expect(list).not.toContain("postback_key_hash");
    expect(list).not.toContain(row.postback_key_hash);
  });

  it("轮换：再次生成得到新密钥，旧摘要被替换", async () => {
    const net = await newNetwork();
    const first = (await (await call("POST", `/api/admin/networks/${net.id}/postback-key`)).json()) as any;
    const second = (await (await call("POST", `/api/admin/networks/${net.id}/postback-key`)).json()) as any;
    expect(second.key).not.toBe(first.key);
    const row = await stored(net.id);
    expect(row.postback_key_hash).toBe(await sha256Hex(second.key));
    expect(row.postback_key_hash).not.toBe(await sha256Hex(first.key));
  });

  it("吊销：清空摘要与前缀，之后可重新生成", async () => {
    const net = await newNetwork();
    await call("POST", `/api/admin/networks/${net.id}/postback-key`);
    const res = await call("DELETE", `/api/admin/networks/${net.id}/postback-key`);
    expect(res.status).toBe(200);
    const row = await stored(net.id);
    expect(row.postback_key_hash).toBeNull();
    expect(row.postback_key_prefix).toBeNull();
    expect((await call("POST", `/api/admin/networks/${net.id}/postback-key`)).status).toBe(200);
  });

  it("不存在的 Network → 404（生成与吊销）", async () => {
    expect((await call("POST", "/api/admin/networks/99999/postback-key")).status).toBe(404);
    expect((await call("DELETE", "/api/admin/networks/99999/postback-key")).status).toBe(404);
  });

  it("已归档 Network 不可生成密钥 → 404", async () => {
    const net = await newNetwork();
    expect((await call("DELETE", `/api/admin/networks/${net.id}`)).status).toBe(200);
    expect((await call("POST", `/api/admin/networks/${net.id}/postback-key`)).status).toBe(404);
  });

  it("其他对象没有该端点", async () => {
    DB.raw.exec("INSERT INTO offers(id,name,url) VALUES(41,'O','https://o.test')");
    expect((await call("POST", "/api/admin/offers/41/postback-key")).status).toBe(404);
  });
});

function seedFlowTargets() {
  DB.raw.exec(
    "INSERT INTO offers(id,name,url) VALUES(7,'O7','https://offer7.test'),(8,'O8','https://offer8.test'); INSERT INTO landings(id,name) VALUES(7,'L7'),(8,'L8')",
  );
}

describe("offers CRUD 闭环", () => {
  it("replaces projected parameters when an Offer changes Network and clears a paused Network", async () => {
    const createNetwork = async (name: string, key: string) =>
      (
        (await (
          await call("POST", "/api/admin/networks", {
            name,
            offer_parameters: JSON.stringify([{ name: key, value: "{click_id}" }]),
          })
        ).json()) as any
      ).row;
    const first = await createNetwork("First", "first");
    const second = await createNetwork("Second", "second");
    const offer = ((await (await call("POST", "/api/admin/offers", { ...OFFER, network_id: first.id })).json()) as any)
      .row;
    const snapshot = () => JSON.parse(KV.__store.get(`offer:${offer.id}`));
    expect(snapshot().networkOfferParameters).toEqual([{ name: "first", value: "{click_id}" }]);
    expect((await call("PUT", `/api/admin/offers/${offer.id}`, { ...OFFER, network_id: second.id })).status).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([{ name: "second", value: "{click_id}" }]);
    const update = { name: "Second", offer_parameters: second.offer_parameters };
    expect((await call("PUT", `/api/admin/networks/${second.id}`, { ...update, status: "paused" })).status).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([]);
    expect((await call("PUT", `/api/admin/networks/${second.id}`, { ...update, status: "active" })).status).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([{ name: "second", value: "{click_id}" }]);
    expect((await call("PUT", `/api/admin/offers/${offer.id}`, { ...OFFER, network_id: null })).status).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([]);
  });

  it("publishes Network parameters with Offers and republishes on Network edit, archive and restore", async () => {
    const networkBody = {
      name: "Affiliate",
      offer_parameters: JSON.stringify([{ name: "tid", value: "{click_id}" }]),
      postback_url: "https://tracker.example/postback",
    };
    const network = ((await (await call("POST", "/api/admin/networks", networkBody)).json()) as any).row;
    const offer = (
      (await (await call("POST", "/api/admin/offers", { ...OFFER, network_id: network.id })).json()) as any
    ).row;
    const snapshot = () => JSON.parse(KV.__store.get(`offer:${offer.id}`));
    expect(snapshot().networkOfferParameters).toEqual([{ name: "tid", value: "{click_id}" }]);
    expect(
      (
        await call("PUT", `/api/admin/networks/${network.id}`, {
          ...networkBody,
          offer_parameters: JSON.stringify([{ name: "updated", value: "{click_id}" }]),
        })
      ).status,
    ).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([{ name: "updated", value: "{click_id}" }]);
    expect((await call("DELETE", `/api/admin/networks/${network.id}`)).status).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([]);
    expect((await call("POST", `/api/admin/archive/networks/${network.id}/restore`)).status).toBe(200);
    expect(snapshot().networkOfferParameters).toEqual([{ name: "updated", value: "{click_id}" }]);
  });
  it("建 → 查 → 改 → 删 → 再查 404", async () => {
    const created = await call("POST", "/api/admin/offers", OFFER);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { row } = (await created.json()) as any;
    expect(row).toMatchObject({ name: "Offer A", currency: "USD", status: "active", notes: null });
    // #60：id = INTEGER 自增，出 API 序列化为数字字符串（1, 2, 3…）。
    expect(row.id).toMatch(/^\d+$/);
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

  it("校验失败 → 400 带 issues；重复 URL 允许（#148 不再唯一）", async () => {
    const bad = await call("POST", "/api/admin/offers", { name: "", url: "ftp://x" });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as any;
    expect(body.error).toBe("validation failed");
    expect(body.issues.length).toBeGreaterThanOrEqual(2);

    expect((await call("POST", "/api/admin/offers", OFFER)).status).toBe(201);
    // #148 移除 offers.url 唯一约束，重复 URL 不再 409，允许创建。
    const dup = await call("POST", "/api/admin/offers", OFFER);
    expect(dup.status).toBe(201);
  });

  it("offers 发布持久 DOMAIN_CONFIG_CACHE 快照，删除同步失效", async () => {
    const created = await call("POST", "/api/admin/offers", OFFER);
    const row = ((await created.json()) as any).row;
    expect(KV.put).toHaveBeenCalledWith(`offer:${row.id}`, expect.stringContaining('"url":"https://example.com/a"'));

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
    expect(KV.put).toHaveBeenCalledWith(`campaign:${row.id}`, expect.stringContaining('"defaultSourceId":"fb-ads"'));

    await call("PUT", `/api/admin/campaigns/${row.id}`, { name: "C", default_source_id: null });
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({ campaignId: row.id, defaultSourceId: "" });

    await call("PUT", `/api/admin/campaigns/${row.id}`, { name: "C", default_source_id: "tt-ads" });
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({
      campaignId: row.id,
      defaultSourceId: "tt-ads",
    });

    await call("DELETE", `/api/admin/campaigns/${row.id}`);
    // F7 #7：删除 = 归档，键保留为 state=archived 的墓碑（点击侧对缺失键 fail-open）。
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({ campaignId: row.id, state: "archived" });
  });

  it("campaigns 新建默认 cost_auto=1；显式 0 与更新保留（B1/A3）", async () => {
    const created = await call("POST", "/api/admin/campaigns", { name: "CostAutoDefault" });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.cost_auto).toBe(1);

    const off = await call("POST", "/api/admin/campaigns", { name: "CostAutoOff", cost_auto: 0 });
    expect(off.status).toBe(201);
    expect(((await off.json()) as any).row.cost_auto).toBe(0);

    await call("PUT", `/api/admin/campaigns/${row.id}`, { name: "CostAutoDefault", cost_auto: 0 });
    const fetched = await call("GET", `/api/admin/campaigns/${row.id}`);
    expect(((await fetched.json()) as any).row.cost_auto).toBe(0);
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
      blacklist: JSON.stringify([
        { type: "ip", value: "1.2.3.0/24" },
        { type: "country", value: "CN" },
      ]),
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

  it("#104-S2 flows direct_url：https 入库并入快照；非 https 拒 400；与 rows 互斥 400（POST+PUT）", async () => {
    seedFlowTargets();
    const ok = await call("POST", "/api/admin/flows", {
      name: "D1",
      campaign_id: "camp-d",
      state: "active",
      direct_url: "https://d.example/lp",
    });
    expect(ok.status).toBe(201);
    const row = ((await ok.json()) as any).row;
    expect(row.direct_url).toBe("https://d.example/lp");
    expect(JSON.parse(KV.__store.get("flows:camp-d"))[0]).toMatchObject({
      flowId: row.id,
      directUrl: "https://d.example/lp",
    });

    const bad = await call("POST", "/api/admin/flows", {
      name: "D2",
      campaign_id: "camp-d",
      direct_url: "http://d.example/lp",
    });
    expect(bad.status).toBe(400);

    const mutexPost = await call("POST", "/api/admin/flows", {
      name: "D3",
      campaign_id: "camp-d",
      direct_url: "https://d.example/lp",
      rows: [{ landing_id: null, offer_id: "7", weight: 100, position: 0 }],
    });
    expect(mutexPost.status).toBe(400);

    const mutexPut = await call("PUT", `/api/admin/flows/${row.id}`, {
      name: "D1",
      campaign_id: "camp-d",
      direct_url: "https://d.example/lp",
      rows: [{ landing_id: null, offer_id: "7", weight: 100, position: 0 }],
    });
    expect(mutexPut.status).toBe(400);

    // #153：PUT 不带 rows 键时，DB 存量行仍保留 → 互斥必须照常触发（API 直调绕过路径）。
    const withRows = await call("POST", "/api/admin/flows", {
      name: "D4",
      campaign_id: "camp-d",
      rows: [{ landing_id: null, offer_id: "7", weight: 100, position: 0 }],
    });
    expect(withRows.status).toBe(201);
    const rowFlow = ((await withRows.json()) as any).row;
    const bypassPut = await call("PUT", `/api/admin/flows/${rowFlow.id}`, {
      name: "D4",
      campaign_id: "camp-d",
      direct_url: "https://d.example/lp", // 不带 rows 键
    });
    expect(bypassPut.status).toBe(400);

    // 清空行（rows: []）后不再有存量行 → 同一 PUT 可写入 direct_url。
    const cleared = await call("PUT", `/api/admin/flows/${rowFlow.id}`, {
      name: "D4",
      campaign_id: "camp-d",
      state: "inactive",
      rows: [],
    });
    expect(cleared.status).toBe(200);
    const afterClear = await call("PUT", `/api/admin/flows/${rowFlow.id}`, {
      name: "D4",
      campaign_id: "camp-d",
      state: "active",
      direct_url: "https://d.example/lp",
    });
    expect(afterClear.status).toBe(200);
  });

  it("#104 Flow 创建 rows 后，详情 GET 回读 Schema 行", async () => {
    seedFlowTargets();
    const created = await call("POST", "/api/admin/flows", {
      name: "Multi landing",
      campaign_id: "camp-rows",
      state: "active",
      rows: [
        { landing_id: "7", offer_id: "7", weight: 50, position: 0 },
        { landing_id: "8", offer_id: "8", weight: 50, position: 1 },
      ],
    });

    expect(created.status).toBe(201);
    const flow = ((await created.json()) as any).row;
    const detail = await call("GET", `/api/admin/flows/${flow.id}`);
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as any).row.schema_rows).toEqual([
      { landing_id: "7", offer_id: "7", weight: 50, position: 0 },
      { landing_id: "8", offer_id: "8", weight: 50, position: 1 },
    ]);
  });

  it("#158 concurrent Schema writers use CAS and preserve the complete winning parent/children", async () => {
    seedFlowTargets();
    const created = await call("POST", "/api/admin/flows", { name: "R", campaign_id: "camp-r", state: "inactive" });
    const fid = String(((await created.json()) as any).row.id);
    const batch = DB.batch.bind(DB);
    async function race(first: unknown, second: unknown) {
      let release!: () => void;
      let parked!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const ready = new Promise<void>((r) => {
        parked = r;
      });
      let pause = true;
      DB.batch = async (statements: any[]) => {
        if (pause && statements.some((s) => s.sql?.startsWith("UPDATE flows"))) {
          pause = false;
          parked();
          await gate;
        }
        return batch(statements);
      };
      const pending = call("PUT", `/api/admin/flows/${fid}`, first);
      await ready;
      expect((await call("PUT", `/api/admin/flows/${fid}`, second)).status).toBe(200);
      release();
      expect((await pending).status).toBe(409);
      DB.batch = batch;
    }
    await race({ name: "R", direct_url: "https://r.example/a" }, { name: "R", rows: [{ offer_id: "7", weight: 100 }] });
    expect((await DB.prepare("SELECT direct_url FROM flows WHERE id=?").bind(fid).first()).direct_url).toBeNull();
    expect((await DB.prepare("SELECT weight FROM flow_schema_rows WHERE flow_id=?").bind(fid).first()).weight).toBe(
      100,
    );
    await race(
      { name: "R", rows: [{ offer_id: "7", weight: 50 }] },
      { name: "R", direct_url: "https://r.example/b", rows: [] },
    );
    expect((await DB.prepare("SELECT direct_url FROM flows WHERE id=?").bind(fid).first()).direct_url).toBe(
      "https://r.example/b",
    );
    expect((await DB.prepare("SELECT id FROM flow_schema_rows WHERE flow_id=?").bind(fid).all()).results).toEqual([]);
  });
  it("#163 archived flow PUT returns 404 without changing schema rows", async () => {
    seedFlowTargets();
    const created = await call("POST", "/api/admin/flows", {
      name: "Archived rows",
      campaign_id: "camp-163",
      rows: [{ landing_id: null, offer_id: "7", weight: 80, position: 0 }],
    });
    expect(created.status).toBe(201);
    const flowId = String(((await created.json()) as any).row.id);
    expect((await call("DELETE", `/api/admin/flows/${flowId}`)).status).toBe(200);

    const readRows = async () =>
      (
        await DB.prepare(
          "SELECT landing_id, offer_id, weight, position FROM flow_schema_rows WHERE flow_id = ? ORDER BY position",
        )
          .bind(flowId)
          .all()
      ).results;
    const before = await readRows();
    expect(before).toEqual([{ landing_id: null, offer_id: "7", weight: 80, position: 0 }]);

    const replace = await call("PUT", `/api/admin/flows/${flowId}`, {
      name: "Archived rows",
      campaign_id: "camp-163",
      rows: [{ landing_id: null, offer_id: "8", weight: 20, position: 0 }],
    });
    expect(replace.status).toBe(404);
    expect(await readRows()).toEqual(before);

    const clearAndSetDirect = await call("PUT", `/api/admin/flows/${flowId}`, {
      name: "Archived rows",
      campaign_id: "camp-163",
      rows: [],
      direct_url: "https://example.com/archived",
    });
    expect(clearAndSetDirect.status).toBe(404);
    expect(await readRows()).toEqual(before);
  });

  it("#163 raw child insertion followed by cleanup remains a conflict, not a false 404", async () => {
    const created = await call("POST", "/api/admin/flows", { name: "Race", state: "inactive" });
    const fid = String(((await created.json()) as any).row.id);
    const batch = DB.batch.bind(DB);
    const prepare = DB.prepare.bind(DB);
    DB.batch = async (statements: any[]) => {
      if (statements.some((s) => s.sql?.startsWith("UPDATE flows")))
        DB.raw.prepare("INSERT INTO flow_schema_rows(flow_id,weight) VALUES (?,75)").run(fid);
      return batch(statements);
    };
    DB.prepare = (sql: string) => {
      if (sql === "SELECT id, schema_revision FROM flows WHERE id = ? AND archived_at IS NULL")
        DB.raw.prepare("DELETE FROM flow_schema_rows WHERE flow_id=?").run(fid);
      return prepare(sql);
    };
    const result = await call("PUT", `/api/admin/flows/${fid}`, {
      name: "Race",
      direct_url: "https://example.com/race",
    });
    expect(result.status).toBe(409);
    expect((await prepare("SELECT direct_url FROM flows WHERE id=?").bind(fid).first()).direct_url).toBeNull();
    DB.batch = batch;
    DB.prepare = prepare;
  });
  it("#106-S1 monitoring tasks：CRUD + 手动 Run（交叉校验 400 / 父 flow 404 / last_result 落库）", async () => {
    const flow = await call("POST", "/api/admin/flows", {
      name: "M",
      campaign_id: "camp-m",
      state: "active",
      direct_url: "https://monitor.test",
    });
    expect(flow.status).toBe(201);
    const fid = String(((await flow.json()) as any).row.id);
    const taskPath = `/api/admin/flows/${fid}/monitoring-tasks`;

    // 父 flow 缺失 → 404（任务孤儿不暴露）
    expect((await call("GET", "/api/admin/flows/999999/monitoring-tasks")).status).toBe(404);
    expect((await call("POST", "/api/admin/flows/999999/monitoring-tasks", {})).status).toBe(404);

    // 交叉校验 400：url 目标非 URL / contains 缺关键词 / webhook 缺 action_value / replace_direct_url 非 https
    const base = { condition_type: "url_is_down", action_type: "disable_flow" };
    expect((await call("POST", taskPath, { ...base, target_type: "url", target_value: "not-a-url" })).status).toBe(400);
    expect(
      (
        await call("POST", taskPath, {
          target_type: "url",
          target_value: "https://t.example/",
          condition_type: "contains",
          action_type: "disable_flow",
        })
      ).status,
    ).toBe(400);
    expect(
      (await call("POST", taskPath, { ...base, target_type: "offer", target_value: "1", action_type: "webhook" }))
        .status,
    ).toBe(400);
    expect(
      (
        await call("POST", taskPath, {
          target_type: "url",
          target_value: "https://t.example/",
          condition_type: "url_is_down",
          action_type: "replace_direct_url",
          action_value: "http://insecure.example/x",
        })
      ).status,
    ).toBe(400);

    // 创建（默认 interval=15 / state=active；返回完整行）
    const created = await call("POST", taskPath, {
      target_type: "url",
      target_value: "https://t.example/lp",
      condition_type: "url_is_down",
      action_type: "disable_flow",
    });
    expect(created.status).toBe(201);
    const task = ((await created.json()) as any).task;
    expect(task).toMatchObject({
      flow_id: Number(fid),
      interval_minutes: 15,
      state: "active",
      last_run_at: null,
      last_result: null,
    });
    const tid = String(task.id);

    // 列表 + 更新（condition → contains；interval/state 一并改）
    expect(((await (await call("GET", taskPath)).json()) as any).tasks).toHaveLength(1);
    const monitoringConfig = {
      target_type: "url",
      target_value: "https://t.example/lp",
      condition_type: "contains",
      condition_value: "healthy",
      action_type: "webhook",
      action_value: "https://hook.example/n",
      interval_minutes: 30,
      state: "paused",
    };
    const updated = await call("PUT", `${taskPath}/${tid}`, monitoringConfig);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      task: {
        condition_type: "contains",
        condition_value: "healthy",
        action_type: "webhook",
        interval_minutes: 30,
        state: "paused",
      },
    });
    const pausedTask = await DB.prepare("SELECT task_revision FROM monitoring_tasks WHERE id = ?").bind(tid).first();

    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("<html>healthy</html>", { status: 200 }));
    try {
      // 暂停任务或 Flow 未开启 Monitoring 时，手动 Run 不探测网络、不写运行收据。
      const paused = await call("POST", `${taskPath}/${tid}/run`);
      expect(await paused.json()).toMatchObject({
        run: { outcome: "skipped", cause: "task-unavailable", actionApplied: false },
        task: { last_result: null, last_run_at: null },
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(
        (
          await call("PUT", `${taskPath}/${tid}`, {
            ...monitoringConfig,
            state: "active",
            task_revision: pausedTask.task_revision,
          })
        ).status,
      ).toBe(200);
      const disabled = await call("POST", `${taskPath}/${tid}/run`);
      expect(await disabled.json()).toMatchObject({
        run: { outcome: "skipped", cause: "flow-unavailable", actionApplied: false },
        task: { last_result: null, last_run_at: null },
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(
        (
          await call("PUT", `/api/admin/flows/${fid}`, {
            name: "M",
            campaign_id: "camp-m",
            state: "active",
            monitoring: 1,
          })
        ).status,
      ).toBe(200);

      // 启用后，手动探测体含关键词且 webhook 成功，条件与实际动作分别返回并落库。
      const run = await call("POST", `${taskPath}/${tid}/run`);
      expect(run.status).toBe(200);
      const body = (await run.json()) as any;
      expect(body.run.outcome).toBe("met");
      expect(body.run).toMatchObject({ actionApplied: true, actionState: "applied" });
      expect(body.task.last_result).toBe("met:http-200:contains");
      expect(body.task.last_run_at).toBeTruthy();
      expect(fetch).toHaveBeenCalledTimes(2);
      // 落库断言（列表口径同源）
      const tasks = ((await (await call("GET", taskPath)).json()) as any).tasks;
      expect(tasks[0].last_result).toBe("met:http-200:contains");
    } finally {
      fetch.mockRestore();
    }

    // Run 不存在任务 → 404；PUT 不存在 → 404
    expect((await call("POST", `${taskPath}/999999/run`)).status).toBe(404);
    expect((await call("PUT", `${taskPath}/999999`, {})).status).toBe(404);

    // 删除 → 再删 404；列表清空
    expect((await call("DELETE", `${taskPath}/${tid}`)).status).toBe(200);
    expect((await call("DELETE", `${taskPath}/${tid}`)).status).toBe(404);
    expect(((await (await call("GET", taskPath)).json()) as any).tasks).toHaveLength(0);
  });

  it("#104-S3 flows action：合法 type 入库并入快照；界外 type 拒 400；payload 与 404/无 payload 均可", async () => {
    seedFlowTargets();
    const ok = await call("POST", "/api/admin/flows", {
      name: "A1",
      campaign_id: "camp-a3",
      state: "active",
      action_type: "show_html",
      action_payload: "<b>x</b>",
    });
    expect(ok.status).toBe(201);
    const row = ((await ok.json()) as any).row;
    expect(row.action_type).toBe("show_html");
    expect(JSON.parse(KV.__store.get("flows:camp-a3"))[0]).toMatchObject({
      flowId: row.id,
      actionType: "show_html",
      actionPayload: "<b>x</b>",
    });

    const bad = await call("POST", "/api/admin/flows", {
      name: "A2",
      campaign_id: "camp-a3",
      action_type: "bogus",
    });
    expect(bad.status).toBe(400);

    const noPayload = await call("POST", "/api/admin/flows", {
      name: "A3",
      campaign_id: "camp-a3",
      action_type: "show_404",
    });
    expect(noPayload.status).toBe(201);
    expect(((await noPayload.json()) as any).row.action_payload).toBeNull();

    // payload 上限按 UTF-8 字节计：ASCII 恰好 64KB 放行；多字节（3 字节/字）超限拒 400。
    const okAtLimit = await call("POST", "/api/admin/flows", {
      name: "A4",
      campaign_id: "camp-a3",
      action_type: "show_text",
      action_payload: "a".repeat(65_536),
    });
    expect(okAtLimit.status).toBe(201);

    const tooManyBytes = await call("POST", "/api/admin/flows", {
      name: "A5",
      campaign_id: "camp-a3",
      action_type: "show_text",
      action_payload: "中".repeat(32_768), // 98304 UTF-8 字节，码元仅 32768 → 旧口径会误放行
    });
    expect(tooManyBytes.status).toBe(400);
  });

  it("flows 按 campaign 重建快照；删除后移除（F3）", async () => {
    seedFlowTargets();
    const f = await call("POST", "/api/admin/flows", {
      name: "F1",
      campaign_id: "camp-x",
      offer_id: "7",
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
      offerId: "7",
      // #101：快照 isDefault 三态数字（0 Regular / 1 Default / 2 Forced）。
      isDefault: 0,
      state: "active",
      weight: 30,
      filters: '{"country":["US"]}',
    });

    await call("PUT", `/api/admin/flows/${flow.id}`, {
      name: "F1",
      campaign_id: "camp-x",
      offer_id: "8",
      state: "inactive",
    });
    expect(JSON.parse(KV.__store.get("flows:camp-x"))[0]).toMatchObject({ offerId: "8", state: "inactive" });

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

describe("全部 8 对象可建", () => {
  const PAYLOADS: Record<string, Record<string, unknown>> = {
    offers: { name: "o", url: "https://e.com/o" },
    campaigns: { name: "c" },
    flows: { name: "f", is_default: 1, state: "inactive" },
    landings: { name: "l", type: "redirect", url: "https://landing.example/page" },
    sources: { name: "s", type: "cost_pull" },
    networks: { name: "n" },
    domains: { hostname: "P.Example.COM" },
    groups: { name: "g" },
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

describe("F7 #3 对象编辑器字段（#15–#21）", () => {
  it("7 对象新字段写入/读回", async () => {
    const campaign = await call("POST", "/api/admin/campaigns", {
      name: "C-full",
      default_source_id: "src-1",
      domain_id: "dom-1",
      alias: "cmp-alias",
      group_name: "Group A",
      flow_rotation: "random",
      cost_model: "cpa",
      cost: 12.5,
      parameters: JSON.stringify([{ name: "utm_source", value: "fb" }]),
      s2s_postbacks: JSON.stringify([
        {
          name: "approved",
          value: "https://post.example/cb",
          method: "POST",
          statuses: ["sale", "lead"],
          params: [
            { name: "keyword", value: "{keyword}" },
            { name: "cost", value: "{cost}" },
          ],
        },
      ]),
    });
    expect(campaign.status).toBe(201);
    const cId = ((await campaign.json()) as any).row.id;
    const cRow = ((await (await call("GET", `/api/admin/campaigns/${cId}`)).json()) as any).row;
    expect(cRow).toMatchObject({
      domain_id: "dom-1",
      alias: "cmp-alias",
      group_name: "Group A",
      flow_rotation: "random",
      cost_model: "cpa",
      cost: 12.5,
      default_source_id: "src-1",
    });
    expect(JSON.parse(cRow.parameters)).toEqual([{ name: "utm_source", value: "fb" }]);
    expect(JSON.parse(cRow.s2s_postbacks)).toEqual([
      {
        name: "approved",
        value: "https://post.example/cb",
        method: "POST",
        statuses: ["sale", "lead"],
        params: [
          { name: "keyword", value: "{keyword}" },
          { name: "cost", value: "{cost}" },
        ],
      },
    ]);

    const offer = await call("POST", "/api/admin/offers", {
      name: "O-full",
      url: "https://offer.example/o",
      group_name: "Group O",
      network_id: "net-1",
      offer_type: "redirect",
      redirect_type: "301",
      settings: JSON.stringify([{ name: "use_https", value: "1" }]),
      values_json: JSON.stringify([{ name: "payout", value: "3.5" }]),
    });
    expect(offer.status).toBe(201);
    const oRow = (
      (await (await call("GET", `/api/admin/offers/${((await offer.json()) as any).row.id}`)).json()) as any
    ).row;
    expect(oRow).toMatchObject({
      group_name: "Group O",
      network_id: "net-1",
      offer_type: "redirect",
      redirect_type: "301",
    });
    expect(JSON.parse(oRow.settings)).toEqual([{ name: "use_https", value: "1" }]);
    expect(JSON.parse(oRow.values_json)).toEqual([{ name: "payout", value: "3.5" }]);

    const flow = await call("POST", "/api/admin/flows", {
      name: "F-full",
      campaign_id: cId,
      state: "inactive",
      collect_clicks: 0,
      schema_type: "preload",
      monitoring: 1,
      notes: "flow note",
      position: 7,
    });
    expect(flow.status).toBe(201);
    const fRow = ((await (await call("GET", `/api/admin/flows/${((await flow.json()) as any).row.id}`)).json()) as any)
      .row;
    expect(fRow).toMatchObject({
      collect_clicks: 0,
      schema_type: "preload",
      monitoring: 1,
      notes: "flow note",
      position: 7,
    });

    const source = await call("POST", "/api/admin/sources", {
      name: "S-full",
      template: "facebook",
      traffic_loss: 12.5,
      s2s_postback: "https://track.example/s2s",
      api_config: JSON.stringify([{ name: "account", value: "ref-1" }]),
    });
    expect(source.status).toBe(201);
    const sRow = (
      (await (await call("GET", `/api/admin/sources/${((await source.json()) as any).row.id}`)).json()) as any
    ).row;
    expect(sRow).toMatchObject({ template: "facebook", traffic_loss: 12.5, s2s_postback: "https://track.example/s2s" });
    expect(JSON.parse(sRow.api_config)).toEqual([{ name: "account", value: "ref-1" }]);

    const network = await call("POST", "/api/admin/networks", {
      name: "N-full",
      template: "affise",
      postback_url: "https://net.example/postback",
      offer_parameters: JSON.stringify([{ name: "aff_sub", value: "{click_id}" }]),
    });
    expect(network.status).toBe(201);
    const nRow = (
      (await (await call("GET", `/api/admin/networks/${((await network.json()) as any).row.id}`)).json()) as any
    ).row;
    expect(nRow).toMatchObject({ template: "affise", postback_url: "https://net.example/postback" });
    expect(JSON.parse(nRow.offer_parameters)).toEqual([{ name: "aff_sub", value: "{click_id}" }]);

    const landing = await call("POST", "/api/admin/landings", {
      name: "L-full",
      group_name: "Group L",
      folder: "promo/2026",
    });
    expect(landing.status).toBe(201);
    const lRow = (
      (await (await call("GET", `/api/admin/landings/${((await landing.json()) as any).row.id}`)).json()) as any
    ).row;
    expect(lRow).toMatchObject({ group_name: "Group L", folder: "promo/2026" });

    const domain = await call("POST", "/api/admin/domains", {
      hostname: "full.example.com",
      group_name: "Group D",
      status: "paused",
      crawlers: 0,
      admin_dashboard: 1,
      https_only: 0,
      index_page: "redirect",
    });
    expect(domain.status).toBe(201);
    const dRow = (
      (await (await call("GET", `/api/admin/domains/${((await domain.json()) as any).row.id}`)).json()) as any
    ).row;
    expect(dRow).toMatchObject({
      group_name: "Group D",
      status: "paused",
      crawlers: 0,
      admin_dashboard: 1,
      https_only: 0,
      index_page: "redirect",
    });
  });

  it("非法枚举/数值/URL/行结构 → 400", async () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ["campaigns", { name: "c", flow_rotation: "bad" }],
      ["campaigns", { name: "c", cost_model: "bad" }],
      ["campaigns", { name: "c", cost: -1 }],
      ["campaigns", { name: "c", parameters: "{not-json" }],
      ["campaigns", { name: "c", s2s_postbacks: JSON.stringify([{ name: "approved", value: "ftp://x" }]) }],
      // #72：扩展键校验——method 枚举 / statuses 枚举 / params 行结构。
      [
        "campaigns",
        { name: "c", s2s_postbacks: JSON.stringify([{ name: "p", value: "https://x/cb", method: "PUT" }]) },
      ],
      [
        "campaigns",
        { name: "c", s2s_postbacks: JSON.stringify([{ name: "p", value: "https://x/cb", statuses: ["confirmed"] }]) },
      ],
      ["campaigns", { name: "c", s2s_postbacks: JSON.stringify([{ name: "p", value: "https://x/cb", params: [{}] }]) }],
      ["offers", { name: "o", url: "https://e.com/o", offer_type: "bad" }],
      ["offers", { name: "o", url: "https://e.com/o", redirect_type: "307" }],
      ["flows", { name: "f", schema_type: "bad" }],
      ["sources", { name: "s", traffic_loss: 101 }],
      ["sources", { name: "s", s2s_postback: "javascript:alert(1)" }],
      ["networks", { name: "n", postback_url: "ftp://net.example/x" }],
      ["domains", { hostname: "bad.example.com", index_page: "bad" }],
    ];
    for (const [entity, payload] of bad) {
      const res = await call("POST", `/api/admin/${entity}`, payload);
      expect(res.status, `${entity} ${JSON.stringify(payload)}`).toBe(400);
    }
  });

  it("Landing ZIP：类型/大小/魔数校验；元数据存 KV，内容不下发", async () => {
    const created = await call("POST", "/api/admin/landings", { name: "L-zip" });
    const id = ((await created.json()) as any).row.id;
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);

    const wrongExt = new FormData();
    wrongExt.append("file", new File([zipBytes], "lp.txt", { type: "text/plain" }));
    expect(
      (
        await app.request(
          `/api/admin/landings/${id}/zip`,
          { method: "POST", headers: AUTH.headers, body: wrongExt },
          env(),
        )
      ).status,
    ).toBe(400);

    const badMagic = new FormData();
    badMagic.append("file", new File([new Uint8Array([1, 2, 3, 4])], "lp.zip", { type: "application/zip" }));
    expect(
      (
        await app.request(
          `/api/admin/landings/${id}/zip`,
          { method: "POST", headers: AUTH.headers, body: badMagic },
          env(),
        )
      ).status,
    ).toBe(400);

    const tooLarge = new FormData();
    tooLarge.append("file", new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.zip", { type: "application/zip" }));
    expect(
      (
        await app.request(
          `/api/admin/landings/${id}/zip`,
          { method: "POST", headers: AUTH.headers, body: tooLarge },
          env(),
        )
      ).status,
    ).toBe(400);

    const ok = new FormData();
    ok.append("file", new File([zipBytes], "lp.zip", { type: "application/zip" }));
    const uploaded = await app.request(
      `/api/admin/landings/${id}/zip`,
      { method: "POST", headers: AUTH.headers, body: ok },
      env(),
    );
    expect(uploaded.status).toBe(200);
    const meta = ((await uploaded.json()) as any).zip;
    expect(meta).toMatchObject({ name: "lp.zip", size: zipBytes.length });
    expect(JSON.parse(KV.__store.get(`landing-zip:${id}`)).data).toBeTruthy();

    const read = await app.request(`/api/admin/landings/${id}/zip`, { headers: AUTH.headers }, env());
    const readMeta = ((await read.json()) as any).zip;
    expect(readMeta).toMatchObject({ name: "lp.zip", size: zipBytes.length });
    expect(readMeta.data).toBeUndefined();

    const missing = await app.request(
      `/api/admin/landings/absent/zip`,
      { method: "POST", headers: AUTH.headers, body: ok },
      env(),
    );
    expect(missing.status).toBe(404);
  });

  it("#543 K2：真实 ZIP 上传即解包落 KV，经 /lp 可访问完整站点", async () => {
    const created = await call("POST", "/api/admin/landings", { name: "L-site" });
    const id = ((await created.json()) as any).row.id;
    const zip = await buildZip([
      { path: "index.html", content: "<h1>Landing</h1><link rel=stylesheet href=assets/app.css>" },
      { path: "assets/app.css", content: "body{color:green}", method: 8 },
      { path: "assets/img/logo.jpeg", content: new Uint8Array([255, 216, 255]) },
    ]);
    const form = new FormData();
    form.append("file", new File([zip], "site.zip", { type: "application/zip" }));
    const res = await app.request(
      `/api/admin/landings/${id}/zip`,
      { method: "POST", headers: AUTH.headers, body: form },
      env(),
    );
    expect(res.status).toBe(200);
    const index = JSON.parse(KV.__store.get(`landing-site:${id}:index`));
    expect(index.files.map((f: any) => f.path).sort()).toEqual([
      "assets/app.css",
      "assets/img/logo.jpeg",
      "index.html",
    ]);
    const served = await app.request(
      `http://tracker.example/lp/site/${id}/`,
      { headers: { host: "tracker.example" } },
      env(),
    );
    expect(served.status).toBe(200);
    expect(await served.text()).toContain("<h1>Landing</h1>");
  });

  it("#543 K2：含路径穿越或单文件超限条目的 ZIP 整包拒绝", async () => {
    const created = await call("POST", "/api/admin/landings", { name: "L-trav" });
    const id = ((await created.json()) as any).row.id;

    const traversal = await buildZip([{ path: "../evil.html", content: "x" }]);
    const tForm = new FormData();
    tForm.append("file", new File([traversal], "t.zip", { type: "application/zip" }));
    const tRes = await app.request(
      `/api/admin/landings/${id}/zip`,
      { method: "POST", headers: AUTH.headers, body: tForm },
      env(),
    );
    expect(tRes.status).toBe(400);

    const big = await buildZip([{ path: "index.html", content: new Uint8Array(5 * 1024 * 1024 + 1), method: 8 }]);
    const bForm = new FormData();
    bForm.append("file", new File([big], "b.zip", { type: "application/zip" }));
    const bRes = await app.request(
      `/api/admin/landings/${id}/zip`,
      { method: "POST", headers: AUTH.headers, body: bForm },
      env(),
    );
    expect(bRes.status).toBe(400);
    expect(KV.__store.has(`landing-site:${id}:index`)).toBe(false);
  });
});

describe("#22 Groups 与对象归属", () => {
  const GROUP_OBJECTS = ["campaigns", "offers", "landings", "sources", "networks", "domains"] as const;
  const payloadFor = (name: string, groupName: string): Record<string, unknown> => {
    switch (name) {
      case "campaigns":
        return { name: "c", group_name: groupName };
      case "offers":
        return { name: "o", url: "https://e.com/o", group_name: groupName };
      case "landings":
        return { name: "l", group_name: groupName };
      case "sources":
        return { name: "s", group_name: groupName };
      case "networks":
        return { name: "n", group_name: groupName };
      default:
        return { hostname: "a.example.com", group_name: groupName };
    }
  };

  it("Groups CRUD：名称唯一、6 类对象可设置、group 过滤命中子集、改名级联、删除在用 409", async () => {
    const created = await call("POST", "/api/admin/groups", { name: "Group A", notes: "first" });
    expect(created.status).toBe(201);
    const group = ((await created.json()) as any).row;
    expect(group).toMatchObject({ name: "Group A", notes: "first" });
    expect((await call("POST", "/api/admin/groups", { name: "Group A" })).status).toBe(409);
    expect((await call("POST", "/api/admin/groups", { name: "   " })).status).toBe(400);
    expect((await call("POST", "/api/admin/groups", { name: "Group B" })).status).toBe(201);

    for (const name of GROUP_OBJECTS) {
      const r = await call("POST", `/api/admin/${name}`, payloadFor(name, "Group A"));
      expect(r.status).toBe(201);
      expect(((await r.json()) as any).row.group_name).toBe("Group A");
    }
    await call("POST", "/api/admin/campaigns", { name: "other", group_name: "Group B" });

    expect(((await (await call("GET", "/api/admin/campaigns?group=Group%20A")).json()) as any).total).toBe(1);
    for (const name of GROUP_OBJECTS) {
      const body = (await (await call("GET", `/api/admin/${name}?group=Group%20A`)).json()) as any;
      expect(body.total).toBe(1);
      expect(body.rows[0].group_name).toBe("Group A");
    }
    // 不存在的 Group 返回空集而不是全表。
    expect(((await (await call("GET", "/api/admin/offers?group=nope")).json()) as any).total).toBe(0);

    // 改名：同一 batch 级联更新引用，旧名称不再命中。
    expect((await call("PUT", `/api/admin/groups/${group.id}`, { name: "Group Z", notes: null })).status).toBe(200);
    expect(((await (await call("GET", "/api/admin/offers?group=Group%20A")).json()) as any).total).toBe(0);
    for (const name of GROUP_OBJECTS) {
      expect(((await (await call("GET", `/api/admin/${name}?group=Group%20Z`)).json()) as any).total).toBe(1);
    }
    // 改名为已存在的名称 → 409，且原名称保持。
    expect((await call("PUT", `/api/admin/groups/${group.id}`, { name: "Group B" })).status).toBe(409);
    expect(
      ((await (await call("GET", "/api/admin/groups")).json()) as any).rows.map((r: any) => r.name).sort(),
    ).toEqual(["Group B", "Group Z"]);

    // 仍被引用 → 409 + 各表引用计数。
    const inUse = await call("DELETE", `/api/admin/groups/${group.id}`);
    expect(inUse.status).toBe(409);
    const body = (await inUse.json()) as any;
    expect(body.references).toEqual({
      campaigns: 1,
      offers: 1,
      landings: 1,
      sources: 1,
      networks: 1,
      domains: 1,
    });
  });

  it("清空引用后 Group 可归档；Campaign/Offer 的 source/network 过滤命中", async () => {
    const gid = ((await (await call("POST", "/api/admin/groups", { name: "Group C" })).json()) as any).row.id;
    const source = ((await (await call("POST", "/api/admin/sources", { name: "src" })).json()) as any).row;
    const network = ((await (await call("POST", "/api/admin/networks", { name: "net" })).json()) as any).row;
    const campaign = (
      (await (
        await call("POST", "/api/admin/campaigns", { name: "c", default_source_id: source.id, group_name: "Group C" })
      ).json()) as any
    ).row;
    const offer = (
      (await (
        await call("POST", "/api/admin/offers", {
          name: "o",
          url: "https://e.com/o",
          network_id: network.id,
          group_name: "Group C",
        })
      ).json()) as any
    ).row;

    const bySource = (await (
      await call("GET", `/api/admin/campaigns?source=${encodeURIComponent(source.id)}`)
    ).json()) as any;
    expect(bySource.rows.map((r: any) => r.id)).toEqual([campaign.id]);
    const byNetwork = (await (
      await call("GET", `/api/admin/offers?network=${encodeURIComponent(network.id)}`)
    ).json()) as any;
    expect(byNetwork.rows.map((r: any) => r.id)).toEqual([offer.id]);

    // 清空引用（Group 删除只拦截 group_name 引用；source/network 过滤不受影响）。
    await call("PUT", `/api/admin/campaigns/${campaign.id}`, {
      name: "c",
      default_source_id: source.id,
      group_name: null,
    });
    await call("PUT", `/api/admin/offers/${offer.id}`, {
      name: "o",
      url: "https://e.com/o",
      network_id: network.id,
      group_name: null,
    });
    expect((await call("DELETE", `/api/admin/groups/${gid}`)).status).toBe(200);
    expect(((await (await call("GET", "/api/admin/groups")).json()) as any).rows).toHaveLength(0);
    expect(((await (await call("GET", "/api/admin/groups?q=Group")).json()) as any).total).toBe(0);
  });
});

describe("#23 批量分配 Group", () => {
  it("成功/失败计数、清空归属、参数校验与不支持的对象", async () => {
    await call("POST", "/api/admin/groups", { name: "Group Bulk" });
    const c1 = ((await (await call("POST", "/api/admin/campaigns", { name: "c1" })).json()) as any).row;
    const c2 = ((await (await call("POST", "/api/admin/campaigns", { name: "c2" })).json()) as any).row;

    // 2 个命中 + 1 个不存在：部分成功，失败项带原因。
    const bulk = await call("PATCH", "/api/admin/campaigns/bulk-group", {
      ids: [c1.id, c2.id, "missing-id"],
      group: "Group Bulk",
    });
    expect(bulk.status).toBe(200);
    const bulkBody = (await bulk.json()) as any;
    expect(bulkBody).toMatchObject({ ok: true, updated: 2 });
    expect(bulkBody.failed).toEqual([{ id: "missing-id", reason: "not found" }]);
    expect(((await (await call("GET", "/api/admin/campaigns?group=Group%20Bulk")).json()) as any).total).toBe(2);

    // 已归档的行不算成功。
    await call("DELETE", `/api/admin/campaigns/${c2.id}`);
    const archived = (await (
      await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: [c2.id], group: "Group Bulk" })
    ).json()) as any;
    expect(archived.updated).toBe(0);
    expect(archived.failed).toEqual([{ id: c2.id, reason: "not found" }]);

    // 清空归属（group=null）后不再命中该 Group。
    const cleared = (await (
      await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: [c1.id], group: null })
    ).json()) as any;
    expect(cleared).toMatchObject({ updated: 1, failed: [] });
    expect(((await (await call("GET", "/api/admin/campaigns?group=Group%20Bulk")).json()) as any).total).toBe(0);

    // 参数/目标校验。
    expect((await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: [], group: "Group Bulk" })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: "c1", group: "Group Bulk" })).status).toBe(
      400,
    );
    expect((await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: [c1.id], group: "  " })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: [c1.id] })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/campaigns/bulk-group", { ids: [c1.id], group: "nope" })).status).toBe(404);
    // flows 没有 group_name 列。
    expect((await call("PATCH", "/api/admin/flows/bulk-group", { ids: ["f1"], group: "Group Bulk" })).status).toBe(400);
  });

  it("6 类对象均可批量分配；重复 ID 去重", async () => {
    await call("POST", "/api/admin/groups", { name: "Group All" });
    const source = ((await (await call("POST", "/api/admin/sources", { name: "s" })).json()) as any).row;
    const network = ((await (await call("POST", "/api/admin/networks", { name: "n" })).json()) as any).row;
    const rows: Record<string, string> = {
      campaigns: ((await (await call("POST", "/api/admin/campaigns", { name: "c" })).json()) as any).row.id,
      offers: ((await (await call("POST", "/api/admin/offers", { name: "o", url: "https://e.com/o" })).json()) as any)
        .row.id,
      landings: ((await (await call("POST", "/api/admin/landings", { name: "l" })).json()) as any).row.id,
      sources: source.id,
      networks: network.id,
      domains: ((await (await call("POST", "/api/admin/domains", { hostname: "bulk.example.com" })).json()) as any).row
        .id,
    };
    for (const [name, id] of Object.entries(rows)) {
      const res = await call("PATCH", `/api/admin/${name}/bulk-group`, { ids: [id, id], group: "Group All" });
      expect(res.status).toBe(200);
      expect((await res.json()) as any).toMatchObject({ updated: 1, failed: [] });
      expect(((await (await call("GET", `/api/admin/${name}?group=Group%20All`)).json()) as any).total).toBe(1);
    }
  });
});

describe("列表参数与鉴权", () => {
  it("limit 越界 → 400；offset 生效", async () => {
    expect((await call("GET", "/api/admin/offers?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/admin/offers?limit=1001")).status).toBe(400);
    // #55：UI 选项/默认值 250 必须可用（回归：prod 曾因上限 200 对默认列表 400）。
    expect((await call("GET", "/api/admin/offers?limit=250")).status).toBe(200);
    // Campaigns Mantine 页大小 500/1000：上限须与前端选项对齐。
    expect((await call("GET", "/api/admin/offers?limit=1000")).status).toBe(200);
    expect((await call("GET", "/api/admin/offers?offset=-1")).status).toBe(400);
    await call("POST", "/api/admin/offers", { name: "7", url: "https://e.com/1" });
    await call("POST", "/api/admin/offers", { name: "8", url: "https://e.com/2" });
    const page = (await (await call("GET", "/api/admin/offers?limit=1&offset=1")).json()) as any;
    expect(page.rows).toHaveLength(1);
  });

  it("#24 服务端分页：>200 行可取到末页，返回过滤后 total", async () => {
    const ins = DB.raw.prepare("INSERT INTO offers (id, name, url, status) VALUES (?, ?, ?, ?)");
    for (let i = 1; i <= 250; i++) {
      // #60：id 为 INTEGER 自增，直插也须绑数字。
      const n = String(i).padStart(3, "0");
      ins.run(i, `Offer ${n}`, `https://e.com/${i}`, i % 2 === 0 ? "paused" : "active");
    }

    const first = (await (await call("GET", "/api/admin/offers?limit=200&offset=0&sort=name&order=asc")).json()) as any;
    expect(first.total).toBe(250);
    expect(first.rows).toHaveLength(200);
    expect(first.rows[0].name).toBe("Offer 001");

    const last = (await (
      await call("GET", "/api/admin/offers?limit=200&offset=200&sort=name&order=asc")
    ).json()) as any;
    expect(last.total).toBe(250);
    expect(last.rows).toHaveLength(50);
    expect(last.rows[0].name).toBe("Offer 201");
    expect(last.rows[49].name).toBe("Offer 250");

    const qs = new URLSearchParams({ q: "offer 25", state: "paused", limit: "200" });
    const filtered = (await (await call("GET", `/api/admin/offers?${qs}`)).json()) as any;
    expect(filtered.total).toBe(filtered.rows.length);
    expect(filtered.total).toBeGreaterThan(0);
    for (const row of filtered.rows) {
      expect(String(row.name).toLowerCase()).toContain("offer 25");
      expect(row.status).toBe("paused");
    }

    // 注入式输入走值绑定：命中 0 行而不是报错或匹配全表。
    const injected = (await (
      await call("GET", `/api/admin/offers?q=${encodeURIComponent("' OR 1=1 --")}`)
    ).json()) as any;
    expect(injected.total).toBe(0);
  });

  it("#24 排序列/方向不在白名单 → 400", async () => {
    expect((await call("GET", "/api/admin/offers?sort=payout;DROP%20TABLE%20offers")).status).toBe(400);
    expect((await call("GET", "/api/admin/offers?sort=nope")).status).toBe(400);
    expect((await call("GET", "/api/admin/offers?order=sideways")).status).toBe(400);
    // 白名单内的列可用。
    expect((await call("GET", "/api/admin/offers?sort=payout&order=asc")).status).toBe(200);
  });

  it("无 token 的 CRUD 请求 → 401", async () => {
    const r = await app.request("/api/admin/offers", {}, env());
    expect(r.status).toBe(401);
  });
});

describe("共享 Flow：列表按 campaign_id 关联过滤 + campaign_count", () => {
  it("关联过滤走 campaign_flows；未关联的 legacy 行仍按其 campaign_id 归属", async () => {
    DB.raw.exec(`
      INSERT INTO campaigns(id,name) VALUES('1','One'),('2','Two'),('3','Gone');
      INSERT INTO flows(id,campaign_id,name) VALUES
        ('10',NULL,'Shared'),
        ('11','1','LegacyOwned'),
        ('12',NULL,'BoundElsewhere');
      INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1','10'),('2','10'),('2','12');`);

    const one = (await (await call("GET", "/api/admin/flows?campaign_id=1")).json()) as any;
    expect(one.rows.map((r: any) => String(r.id)).sort()).toEqual(["10", "11"]);
    const two = (await (await call("GET", "/api/admin/flows?campaign_id=2")).json()) as any;
    // 10 由关联可见；11 的 legacy campaign_id 是 1，不应被 2 看到。
    expect(two.rows.map((r: any) => String(r.id)).sort()).toEqual(["10", "12"]);

    // campaign_count = 非归档 Campaign 引用数（legacy 无关联行按自身 campaign_id 计入）。
    const all = (await (await call("GET", "/api/admin/flows")).json()) as any;
    const counts = Object.fromEntries(all.rows.map((r: any) => [String(r.id), r.campaign_count]));
    expect(counts).toEqual({ "10": 2, "11": 1, "12": 1 });
    // campaign_ids 是关联派生的成员集合：镜像列只命名其中一个 Campaign，不能用来推断归属。
    const links = Object.fromEntries(all.rows.map((r: any) => [String(r.id), r.campaign_ids]));
    expect(links).toEqual({ "10": ["1", "2"], "11": ["1"], "12": ["2"] });
    expect(all.rows.every((r: any) => r.campaign_count === r.campaign_ids.length)).toBe(true);
    DB.raw.exec("UPDATE campaigns SET archived_at='2026-01-01T00:00:00.000Z' WHERE id IN ('2','3')");
    const archived = (await (await call("GET", "/api/admin/flows")).json()) as any;
    // 归档 Campaign 不再计入：10 只剩 1，12 归 0（11 的 legacy 归属 1 仍在）。
    expect(Object.fromEntries(archived.rows.map((r: any) => [String(r.id), r.campaign_count]))).toEqual({
      "10": 1,
      "11": 1,
      "12": 0,
    });
    expect(Object.fromEntries(archived.rows.map((r: any) => [String(r.id), r.campaign_ids]))).toEqual({
      "10": ["1"],
      "11": ["1"],
      "12": [],
    });
  });

  it("Campaign 作用域列表返回该 Campaign 的关联路由值，而不是 Flow 自身的默认值", async () => {
    DB.raw.exec(`
      INSERT INTO campaigns(id,name) VALUES('1','One'),('2','Two');
      INSERT INTO flows(id,campaign_id,name,weight,position,is_default,state,collect_clicks)
        VALUES('20','1','Shared',100,0,2,'active',1);
      INSERT INTO campaign_flows(campaign_id,flow_id,weight,position,is_default,state,collect_clicks)
        VALUES('1','20',100,0,2,'active',1),('2','20',30,5,0,'inactive',0);`);

    const two = (await (await call("GET", "/api/admin/flows?campaign_id=2")).json()) as any;
    expect(two.rows).toHaveLength(1);
    const [row] = two.rows;
    // 关联行的 per-Campaign 覆盖优先；只读 flows 行会错误地回显出 100/0/2/active/1。
    expect([row.weight, row.position, row.is_default, row.state, row.collect_clicks]).toEqual([
      30,
      5,
      0,
      "inactive",
      0,
    ]);

    // 状态过滤同样走生效值：Campaign 2 上该 Flow 已停用。
    const inactive = (await (await call("GET", "/api/admin/flows?campaign_id=2&state=inactive")).json()) as any;
    expect(inactive.total).toBe(1);
    const active = (await (await call("GET", "/api/admin/flows?campaign_id=2&state=active")).json()) as any;
    expect(active.total).toBe(0);
    const activeOnOne = (await (await call("GET", "/api/admin/flows?campaign_id=1&state=active")).json()) as any;
    expect(activeOnOne.total).toBe(1);

    DB.raw.exec("UPDATE flows SET state='inactive' WHERE id=20");
    const globallyInactive = await (await call("GET", "/api/admin/flows?campaign_id=1&state=inactive")).json();
    expect(globallyInactive).toMatchObject({ total: 1, rows: [{ state: "inactive", association_state: "active" }] });
  });
});

describe("#50 Domains 健康监控", () => {
  let fetchMock: MockInstance<typeof fetch>;

  beforeEach(() => {
    fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  });

  afterEach(() => {
    try {
      // Assert outside the mock so errors caught by the probe cannot hide an unexpected destination.
      for (const [input, init] of fetchMock.mock.calls) {
        const url = requestUrl(input);
        url.search = "";
        // #436：除 DNS 外，注册商探测打 rdap.org（公共 RDAP bootstrap），同样不得打被检域名本身。
        if (url.origin === "https://rdap.org" || url.origin === "https://rdap.verisign.com") {
          expect(url.pathname.includes("/domain/")).toBe(true);
          continue;
        }
        expect(url.href).toBe("https://cloudflare-dns.com/dns-query");
        // #436：Workers 不支持 redirect:"error"，改用 manual + 显式拒绝 3xx。
        expect(init?.redirect ?? (input instanceof Request ? input.redirect : undefined)).toBe("manual");
      }
    } finally {
      fetchMock.mockRestore();
    }
  });

  function requestUrl(input: Parameters<typeof fetch>[0]) {
    return new URL(input instanceof Request ? input.url : input);
  }

  function dnsResponse(url: URL) {
    const type = url.searchParams.get("type");
    if (type === "A") return Response.json({ Status: 0, Answer: [{ type: 1, data: "192.0.2.1" }] });
    if (type === "NS") {
      return Response.json({
        Status: 0,
        Answer: [{ name: url.searchParams.get("name") + ".", type: 2, data: "alice.ns.cloudflare.com." }],
      });
    }
    return Response.json({ Status: 0, Answer: [] });
  }

  const unverifiedHttpFields = { is_ssl: null, ssl_redirect: null, cloudflare_proxy: null };

  it("手动探测 POST :id/check 落库健康+元数据列（DNS 失败 → fail；成功 → unverified）", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "check.example.com" })).json()) as any;
    const id = created.row.id;

    fetchMock.mockRejectedValue(new Error("fixture DNS failure"));
    const fail = await call("POST", `/api/admin/domains/${id}/check`);
    expect(fail.status).toBe(200);
    const failBody = (await fail.json()) as any;
    expect(failBody).toMatchObject({ ok: true, check_status: "fail", error_status: "DNS", ...unverifiedHttpFields });
    expect(failBody.error_note).toContain("fixture DNS failure");
    expect(typeof failBody.next_check_at).toBe("string");

    // 落库断言：健康三列 + 元数据列已写，未碰 updated_at。
    const row = (await (await call("GET", `/api/admin/domains/${id}`)).json()) as any;
    expect(row.row.check_status).toBe("fail");
    expect(typeof row.row.last_checked_at).toBe("string");
    expect(row.row.error_note).toBe(failBody.error_note);
    expect(row.row.error_status).toBe("DNS");
    expect(row.row.error_solution).toBe(failBody.error_solution);
    expect(row.row.error_solution).toContain("registrar");
    expect(row.row.updated_at).toBe(created.row.updated_at);

    fetchMock.mockImplementation(async (input) => dnsResponse(requestUrl(input)));
    const verifiedDns = await call("POST", `/api/admin/domains/${id}/check`);
    expect(verifiedDns.status).toBe(200);
    const dnsBody = (await verifiedDns.json()) as any;
    const dnsEvidence = {
      check_status: "unverified",
      ...unverifiedHttpFields,
      registrar: null,
      dns_provider: "Cloudflare",
      dns_nameservers: "alice.ns.cloudflare.com",
      error_status: null,
      error_solution: null,
    };
    expect(dnsBody).toMatchObject({ ok: true, ...dnsEvidence });
    expect(dnsBody.error_note).toContain("HTTP/TLS probes are disabled");
    const row2 = (await (await call("GET", `/api/admin/domains/${id}`)).json()) as any;
    expect(row2.row).toMatchObject(dnsEvidence);
    expect(row2.row.next_check_at).toMatch(/T\d{2}:07:00\.000Z$/);
    const list = (await (await call("GET", "/api/admin/domains")).json()) as any;
    expect(list.rows[0]).toMatchObject(dnsEvidence);
  });

  it("concurrent rename during manual probe returns 409 and does not save stale results", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "race.example.com" })).json()) as any;
    const id = created.row.id;
    let renameStatus: number | undefined;
    fetchMock.mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.searchParams.get("name") === "race.example.com" && url.searchParams.get("type") === "A") {
        const update = await call("PUT", `/api/admin/domains/${id}`, { hostname: "renamed.example.com" });
        renameStatus = update.status;
      }
      return dnsResponse(url);
    });

    const result = await call("POST", `/api/admin/domains/${id}/check`);
    expect(renameStatus).toBe(200);
    expect(result.status).toBe(409);
    expect(((await result.json()) as any).error).toContain("changed or was archived");
    const reread = (await (await call("GET", `/api/admin/domains/${id}`)).json()) as any;
    expect(reread.row).toMatchObject({ hostname: "renamed.example.com", check_status: null, last_checked_at: null });
  });

  it("探测端点：不存在/已归档 → 404；domains 之外不挂载（offers :id/check → 404）", async () => {
    expect((await call("POST", "/api/admin/domains/999999/check")).status).toBe(404);
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "arch.example.com" })).json()) as any;
    await call("DELETE", `/api/admin/domains/${created.row.id}`);
    expect((await call("POST", `/api/admin/domains/${created.row.id}/check`)).status).toBe(404);
    // #50 架构判据：check 端点只挂 domains（landings :id/zip 同型先例）。
    const offer = (await (await call("POST", "/api/admin/offers", OFFER)).json()) as any;
    expect((await call("POST", `/api/admin/offers/${offer.row.id}/check`)).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("PUT with the same hostname preserves observed metadata", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "put.example.com" })).json()) as any;
    const id = created.row.id;
    fetchMock.mockImplementation(async (input) => dnsResponse(requestUrl(input)));
    expect((await call("POST", `/api/admin/domains/${id}/check`)).status).toBe(200);
    const put = await call("PUT", `/api/admin/domains/${id}`, { hostname: "PUT.EXAMPLE.COM", status: "paused" });
    expect(put.status).toBe(200);
    const row = (await (await call("GET", `/api/admin/domains/${id}`)).json()) as any;
    expect(row.row.hostname).toBe("put.example.com");
    expect(row.row.check_status).toBe("unverified");
    expect(typeof row.row.last_checked_at).toBe("string");
    expect(row.row.dns_provider).toBe("Cloudflare");
    expect(row.row.dns_nameservers).toBe("alice.ns.cloudflare.com");
  });

  it("#436 renaming a domain clears observations for the previous hostname", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "old.example.com" })).json()) as any;
    const id = created.row.id;
    // Seed every observation, including historical HTTP/TLS observations.
    DB.raw
      .prepare(
        `UPDATE domains SET check_status='fail', last_checked_at='2026-11-19T10:07:00Z',
      error_note='old error', registrar='Old registrar', dns_provider='Old DNS', dns_nameservers='ns.old.example.com',
      ssl_redirect=1, is_ssl=1, cloudflare_proxy=1, error_status='HTTP', error_solution='Old solution',
      next_check_at='2026-11-19T11:07:00Z' WHERE id=?`,
      )
      .run(id);

    const updated = await call("PUT", `/api/admin/domains/${id}`, {
      hostname: "new.example.com",
      admin_dashboard: 1,
    });
    expect(updated.status).toBe(200);
    const expected = {
      hostname: "new.example.com",
      admin_dashboard: 1,
      check_status: null,
      last_checked_at: null,
      error_note: null,
      registrar: null,
      dns_provider: null,
      dns_nameservers: null,
      ssl_redirect: null,
      is_ssl: null,
      cloudflare_proxy: null,
      error_status: null,
      error_solution: null,
      next_check_at: null,
    };
    expect(((await updated.json()) as any).row).toMatchObject(expected);
    expect(((await (await call("GET", `/api/admin/domains/${id}`)).json()) as any).row).toMatchObject(expected);
    const list = (await (await call("GET", "/api/admin/domains")).json()) as any;
    expect(list.rows.find((row: any) => row.id === id)).toMatchObject(expected);
  });

  it("GET 列表自动出健康三列（SELECT * 直通）+ cron runDomainChecks 批量落库", async () => {
    await call("POST", "/api/admin/domains", { hostname: "list1.example.com" });
    await call("POST", "/api/admin/domains", { hostname: "list2.example.com" });
    const archived = (await (await call("POST", "/api/admin/domains", { hostname: "arch.example.com" })).json()) as any;
    await call("DELETE", `/api/admin/domains/${archived.row.id}`);
    fetchMock.mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.searchParams.get("name") === "list1.example.com") return dnsResponse(url);
      throw new Error("dns lookup failed");
    });
    const cronResult = await runDomainChecks(env());
    expect(cronResult.total).toBe(2);
    expect(cronResult.failed).toBe(1);
    expect(cronResult.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostname: "list1.example.com", check_status: "unverified", ...unverifiedHttpFields }),
        expect.objectContaining({ hostname: "list2.example.com", check_status: "fail", error_status: "DNS" }),
      ]),
    );
    expect(fetchMock.mock.calls.map(([input]) => requestUrl(input).searchParams.get("name"))).not.toContain(
      "arch.example.com",
    );
    const list = (await (await call("GET", "/api/admin/domains")).json()) as any;
    const byHostname = new Map<string, any>((list.rows as any[]).map((r) => [r.hostname, r]));
    expect(byHostname.get("list1.example.com")).toMatchObject({ check_status: "unverified", ...unverifiedHttpFields });
    expect(byHostname.get("list2.example.com").check_status).toBe("fail");
    expect(byHostname.get("list2.example.com").error_note).toContain("dns lookup failed");
  });

  it("#436 Campaigns 列：列表为每个域名注入关联未归档 campaign 计数", async () => {
    const dom = (await (await call("POST", "/api/admin/domains", { hostname: "campcount.example" })).json()) as any;
    const domId = dom.row.id;
    // 建一个挂到该域名的 campaign + 一个无关 campaign。
    await call("POST", "/api/admin/campaigns", { name: "C-on-dom", domain_id: domId });
    await call("POST", "/api/admin/campaigns", { name: "C-other" });
    const list = (await (await call("GET", "/api/admin/domains")).json()) as any;
    const row = (list.rows as any[]).find((r) => r.hostname === "campcount.example");
    expect(row).toBeTruthy();
    expect(row.campaigns_count).toBe(1);
  });
});

// Schema/API 对齐 epic（0029，docs/schema-alignment-plan.md）：共用层「打死」read-back——
// POST 新字段 → GET 断言写真；PUT 更新 → GET 断言更新真；非法值 400 不写。运行时消费挂各自 issue。
// #138（0030）：offer_selection 写链 read-back——zod 接受后必须真落列（fields 缺列=API 谎报成功）。
describe("#138 offer_selection read-back（0030）", () => {
  it("flows：POST 真写 + KV 快照携带 + PUT 更新真 + 界外 400", async () => {
    const created = await call("POST", "/api/admin/flows", {
      name: "F-os",
      campaign_id: "camp-os",
      state: "inactive",
      offer_selection: "after_click",
    });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.offer_selection).toBe("after_click");
    expect(JSON.parse(KV.__store.get("flows:camp-os"))[0]).toMatchObject({
      flowId: row.id,
      offerSelection: "after_click",
    });

    const updated = await call("PUT", `/api/admin/flows/${row.id}`, {
      name: "F-os",
      campaign_id: "camp-os",
      offer_selection: "before_click",
    });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as any).row.offer_selection).toBe("before_click");

    const bad = await call("POST", "/api/admin/flows", {
      name: "F-os-bad",
      campaign_id: "camp-os",
      offer_selection: "junk",
    });
    expect(bad.status).toBe(400);
  });
});

describe("#schema-alignment 新字段 read-back（0029）", () => {
  it("campaign Tracking switches survive create/update, fresh GET and runtime projection", async () => {
    const switches = { send_se_referrer: 1, use_title_as_keyword: 1, send_query_params: 1 };
    const created = await call("POST", "/api/admin/campaigns", { name: "Tracking contract", ...switches });
    expect(created.status).toBe(201);
    const { row } = (await created.json()) as any;
    expect(row).toMatchObject(switches);

    const read = await call("GET", `/api/admin/campaigns/${row.id}`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as any).row).toMatchObject(switches);
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({
      sendSeReferrer: true,
      useTitleAsKeyword: true,
      sendQueryParams: true,
    });

    const updatedSwitches = { send_se_referrer: 0, use_title_as_keyword: 1, send_query_params: 0 };
    const updated = await call("PUT", `/api/admin/campaigns/${row.id}`, {
      name: "Tracking contract edited",
      ...updatedSwitches,
    });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as any).row).toMatchObject(updatedSwitches);
    const reread = await call("GET", `/api/admin/campaigns/${row.id}`);
    expect(((await reread.json()) as any).row).toMatchObject(updatedSwitches);
    expect(JSON.parse(KV.__store.get(`campaign:${row.id}`))).toMatchObject({
      sendSeReferrer: false,
      useTitleAsKeyword: true,
      sendQueryParams: false,
    });
  });

  it("offers：#139/#143 八字段 POST 真写 + PUT 更新真 + country 非法 400", async () => {
    const created = await call("POST", "/api/admin/offers", {
      name: "O-align",
      url: "https://e.com/o",
      country: JSON.stringify(["US", "DE"]),
      payout_type: "CPA",
      payout_upsell: 1,
      payout_auto: 1,
      conversion_cap_enabled: 1,
      daily_cap: 500,
      conversion_timezone: "America/New_York",
      alternative_offer_id: "42",
    });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.country).toBe(JSON.stringify(["US", "DE"]));
    expect(row.payout_type).toBe("CPA");
    expect(row.payout_upsell).toBe(1);
    expect(row.payout_auto).toBe(1);
    expect(row.conversion_cap_enabled).toBe(1);
    expect(row.daily_cap).toBe(500);
    expect(row.conversion_timezone).toBe("America/New_York");
    expect(row.alternative_offer_id).toBe("42");

    const updated = await call("PUT", `/api/admin/offers/${row.id}`, {
      name: "O-align",
      url: "https://e.com/o",
      payout_type: "CPC",
      daily_cap: 250,
      country: JSON.stringify(["FR"]),
    });
    expect(updated.status).toBe(200);
    const after = ((await updated.json()) as any).row;
    expect(after.payout_type).toBe("CPC");
    expect(after.daily_cap).toBe(250);
    expect(after.country).toBe(JSON.stringify(["FR"]));

    const cleared = await call("PUT", `/api/admin/offers/${row.id}`, {
      name: "O-align",
      url: "https://e.com/o",
      daily_cap: null,
    });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as any).row.daily_cap).toBeNull();

    const blankCap = await call("POST", "/api/admin/offers", { name: "O-empty", url: "https://e.com/empty" });
    expect(blankCap.status).toBe(201);
    expect(((await blankCap.json()) as any).row.daily_cap).toBeNull();

    const bad = await call("POST", "/api/admin/offers", {
      name: "O-bad",
      url: "https://e.com/o",
      country: JSON.stringify(["USA", "1"]),
    });
    expect(bad.status).toBe(400);
    const badPayoutType = await call("POST", "/api/admin/offers", {
      name: "O-bad2",
      url: "https://e.com/o",
      payout_type: "CPM",
    });
    expect(badPayoutType.status).toBe(400);
  });

  it("campaigns：#135 四字段 POST 真写 + PUT 更新真 + cookies_ttl 界外 400", async () => {
    const created = await call("POST", "/api/admin/campaigns", {
      name: "C-align",
      cookies_ttl: 7776000,
      token: "tok-align",
      bind_visitors: "slo",
      cost_auto: 1,
    });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.cookies_ttl).toBe(7776000);
    expect(row.token).toBe("tok-align");
    expect(row.bind_visitors).toBe("slo");
    expect(row.cost_auto).toBe(1);

    const updated = await call("PUT", `/api/admin/campaigns/${row.id}`, {
      name: "C-align",
      cookies_ttl: 3600,
      token: "tok-2",
      bind_visitors: "s",
    });
    expect(updated.status).toBe(200);
    const after = ((await updated.json()) as any).row;
    expect(after.cookies_ttl).toBe(3600);
    expect(after.token).toBe("tok-2");
    expect(after.bind_visitors).toBe("s");

    const cleared = await call("PUT", `/api/admin/campaigns/${row.id}`, {
      name: "C-align",
      cookies_ttl: null,
    });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as any).row.cookies_ttl).toBeNull();

    const blankTtl = await call("POST", "/api/admin/campaigns", { name: "C-empty" });
    expect(blankTtl.status).toBe(201);
    expect(((await blankTtl.json()) as any).row.cookies_ttl).toBeNull();

    const badTtl = await call("POST", "/api/admin/campaigns", { name: "C-bad", cookies_ttl: 0 });
    expect(badTtl.status).toBe(400);
    const badBind = await call("POST", "/api/admin/campaigns", { name: "C-bad2", bind_visitors: "x" });
    expect(badBind.status).toBe(400);
  });

  it("landings：#144 state 三态真写/更新真 + 界外 400 + 列表 state 过滤", async () => {
    const created = await call("POST", "/api/admin/landings", { name: "L-align", state: "paused" });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.state).toBe("paused");

    const updated = await call("PUT", `/api/admin/landings/${row.id}`, { name: "L-align", state: "archived" });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as any).row.state).toBe("archived");

    const bad = await call("POST", "/api/admin/landings", { name: "L-bad", state: "disabled" });
    expect(bad.status).toBe(400);

    await call("POST", "/api/admin/landings", { name: "L-active", state: "active" });
    const list = (await (await call("GET", "/api/admin/landings?state=active")).json()) as any;
    expect(list.rows.some((r: any) => r.name === "L-active")).toBe(true);
    expect(list.rows.some((r: any) => r.name === "L-align")).toBe(false);
  });

  it("domains：#147 三字段真写 + 更新真 + catch_not_found 界外 400", async () => {
    const created = await call("POST", "/api/admin/domains", {
      hostname: "align.example.com",
      catch_not_found: 1,
      default_campaign_id: "7",
      allow_indexing: 1,
    });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.catch_not_found).toBe(1);
    expect(row.default_campaign_id).toBe("7");
    expect(row.allow_indexing).toBe(1);

    const updated = await call("PUT", `/api/admin/domains/${row.id}`, {
      hostname: "align.example.com",
      catch_not_found: 0,
      allow_indexing: 0,
    });
    expect(updated.status).toBe(200);
    const after = ((await updated.json()) as any).row;
    expect(after.catch_not_found).toBe(0);
    expect(after.allow_indexing).toBe(0);
    // PUT 全量替换：body 未带 default_campaign_id → 被替换为 null（正确语义，非丢字段）。
    expect(after.default_campaign_id).toBeNull();

    const bad = await call("POST", "/api/admin/domains", {
      hostname: "bad.example.com",
      catch_not_found: 2,
    });
    expect(bad.status).toBe(400);
  });

  it("domains：#303 attach/detach 经路由生效（注入假 CF_CLIENT），attach 幂等", async () => {
    const created = await call("POST", "/api/admin/domains", { hostname: "cf.example.com" });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row.cf_status).toBe("external");

    const cfClient = {
      ensureAttached: vi.fn(async () => ({ ok: true, zoneId: "zone-cf", domainId: "dom-cf" })),
      ensureDetached: vi.fn(async () => ({ ok: true })),
    };
    const cfEnv = { ...env(), CF_CLIENT: cfClient } as any;

    const attach = await app.request(`/api/admin/domains/${row.id}/attach`, { method: "POST", ...AUTH }, cfEnv);
    expect(attach.status).toBe(200);
    const attached = (await attach.json()) as any;
    expect(attached.cf_status).toBe("attached");
    expect(attached.cf_zone_id).toBe("zone-cf");

    // 幂等：已 attached 再 attach 不再打 CF。
    await app.request(`/api/admin/domains/${row.id}/attach`, { method: "POST", ...AUTH }, cfEnv);
    expect(cfClient.ensureAttached).toHaveBeenCalledTimes(1);

    const detach = await app.request(`/api/admin/domains/${row.id}/detach`, { method: "POST", ...AUTH }, cfEnv);
    expect(detach.status).toBe(200);
    expect(((await detach.json()) as any).cf_status).toBe("detached");
    expect(cfClient.ensureDetached).toHaveBeenCalledOnce();

    // 状态读回。
    const status = await app.request(`/api/admin/domains/${row.id}/cloudflare`, { ...AUTH }, env());
    expect(status.status).toBe(200);
    expect(((await status.json()) as any).cf_status).toBe("detached");
  });

  it("domains：#303 未配置 CF_CLIENT → attach 502 明确文案（无需真实凭据也不伪造成功）", async () => {
    const created = await call("POST", "/api/admin/domains", { hostname: "nocc.example.com" });
    const row = ((await created.json()) as any).row;
    // env() 无 CF_API_TOKEN/CF_ACCOUNT_ID/CF_WORKER_NAME → createCloudflareClient 未配置分支。
    const attach = await app.request(`/api/admin/domains/${row.id}/attach`, { method: "POST", ...AUTH }, env());
    expect(attach.status).toBe(502);
    const body = (await attach.json()) as any;
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/not configured/);
  });

  it("domains：#147 Host 策略缓存在创建/更新/改名/归档/attach/detach 时主动失效", async () => {
    const hpKey = (h: string) => `hostpolicy:v1:${h}`;
    // 创建 → 删新键。
    const created = await call("POST", "/api/admin/domains", { hostname: "inv.example.com" });
    expect(created.status).toBe(201);
    expect(KV.delete).toHaveBeenCalledWith(hpKey("inv.example.com"));
    const id = ((await created.json()) as any).row.id;

    // 更新（同 host）+ 改名：旧键与新键都删。
    const upd = await call("PUT", `/api/admin/domains/${id}`, { hostname: "inv.example.com", admin_dashboard: 1 });
    expect(upd.status).toBe(200);
    expect(KV.delete).toHaveBeenCalledWith(hpKey("inv.example.com"));
    const renamed = await call("PUT", `/api/admin/domains/${id}`, { hostname: "renamed.example.com" });
    expect(renamed.status).toBe(200);
    expect(KV.delete).toHaveBeenCalledWith(hpKey("inv.example.com"));
    expect(KV.delete).toHaveBeenCalledWith(hpKey("renamed.example.com"));

    // attach / detach（注入假 CF_CLIENT）→ 删该 host 键。
    const cfClient = {
      ensureAttached: vi.fn(async () => ({ ok: true, zoneId: "z", domainId: "d" })),
      ensureDetached: vi.fn(async () => ({ ok: true })),
    };
    const cfEnv = { ...env(), CF_CLIENT: cfClient } as any;
    const attach = await app.request(`/api/admin/domains/${id}/attach`, { method: "POST", ...AUTH }, cfEnv);
    expect(attach.status).toBe(200);
    expect(KV.delete).toHaveBeenCalledWith(hpKey("renamed.example.com"));
    const detach = await app.request(`/api/admin/domains/${id}/detach`, { method: "POST", ...AUTH }, cfEnv);
    expect(detach.status).toBe(200);
    expect(KV.delete).toHaveBeenCalledWith(hpKey("renamed.example.com"));

    // 归档（DELETE=软删）→ 删该 host 键。
    const arch = await call("DELETE", `/api/admin/domains/${id}`);
    expect(arch.status).toBe(200);
    expect(KV.delete).toHaveBeenCalledWith(hpKey("renamed.example.com"));
  });
});

describe("列表读取：fresh 参数与批量 total", () => {
  it("非法 fresh 400", async () => {
    const res = await call("GET", "/api/admin/offers?fresh=true");
    expect(res.status).toBe(400);
  });

  it("total 与列表来自同一次读取（含 offset 超界）", async () => {
    for (const name of ["Batch A", "Batch B", "Batch C"])
      await call("POST", "/api/admin/offers", { name, url: `https://batch.test/${name.replace(" ", "-")}` });
    const page = (await (await call("GET", "/api/admin/offers?q=Batch&limit=2&offset=0")).json()) as any;
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBe(3);
    const beyond = (await (await call("GET", "/api/admin/offers?q=Batch&limit=2&offset=10")).json()) as any;
    expect(beyond.rows).toHaveLength(0);
    expect(beyond.total).toBe(3);
  });

  it("默认走副本会话；fresh=1 与 ADMIN_READ_MODE=primary 走主库", async () => {
    const constraints: string[] = [];
    const dbWithSession = { ...DB, withSession: (constraint: string) => (constraints.push(constraint), DB) };
    const envWith = { ...env(), DB: dbWithSession } as any;
    const get = (path: string, e: any = envWith) => app.request(path, { headers: AUTH.headers }, e);

    expect((await get("/api/admin/offers?limit=1")).status).toBe(200);
    expect(constraints).toEqual(["first-unconstrained"]);

    constraints.length = 0;
    expect((await get("/api/admin/offers?limit=1&fresh=1")).status).toBe(200);
    expect(constraints).toEqual([]);

    constraints.length = 0;
    expect((await get("/api/admin/offers?limit=1", { ...envWith, ADMIN_READ_MODE: "primary" })).status).toBe(200);
    expect(constraints).toEqual(["first-primary"]);

    constraints.length = 0;
    const bookmarked = await app.request(
      "/api/admin/offers?limit=1",
      { headers: { ...AUTH.headers, "x-d1-bookmark": "bm-write-42" } },
      {
        ...env(),
        DB: {
          ...DB,
          withSession: (constraint: string) => (
            constraints.push(constraint),
            { ...DB, getBookmark: () => "bm-read-43" }
          ),
        },
      } as any,
    );
    expect(bookmarked.status).toBe(200);
    expect(constraints).toEqual(["bm-write-42"]);
    expect(bookmarked.headers.get("x-d1-bookmark")).toBe("bm-read-43");
  });
});

const WORKBENCH_SINCE = "2026-11-01T00:00:00.000Z";
const WORKBENCH_UNTIL = "2026-11-02T00:00:00.000Z";

function workbenchRequest(path: string, analytics: unknown) {
  return app.request(path, { headers: AUTH.headers }, { ...env(), ANALYTICS_SQL: analytics, ...withEdgeCache(KV) });
}

function workbenchParams() {
  return new URLSearchParams({ since_iso: WORKBENCH_SINCE, until_iso: WORKBENCH_UNTIL });
}

describe("Sources and Networks workbench metrics", () => {
  describe.each([
    {
      entity: "sources",
      dimension: "sourceId",
      aeColumn: "blob5",
      report: "/over?entity_scope=sources&dim=sourceId&metrics=1",
    },
    { entity: "networks", dimension: "networkId", aeColumn: "blob2", report: "/networks?entity_scope=networks" },
  ])("$entity", ({ entity, dimension, aeColumn, report }) => {
    function seedWorkbench() {
      const expectedRows = Array.from({ length: 26 }, (_, index) => ({
        id: index + 1,
        name: `Match ${index + 1}`,
        state: "active",
        group: "Paid",
        archive: null,
        clicks: [2, 0, 2, null, 10][index] ?? (index === 3 ? null : 1),
      }));
      const fixture = [
        ...expectedRows,
        { id: 27, name: "Other", state: "active", group: "Paid", archive: null, clicks: 200 },
        { id: 28, name: "Match paused", state: "paused", group: "Paid", archive: null, clicks: 300 },
        { id: 29, name: "Match organic", state: "active", group: "Organic", archive: null, clicks: 400 },
        { id: 30, name: "Match archived", state: "active", group: "Paid", archive: WORKBENCH_SINCE, clicks: 500 },
      ];
      const insertEntity = DB.raw.prepare(
        `INSERT INTO ${entity}(id,name,status,group_name,archived_at) VALUES(?,?,?,?,?)`,
      );
      const insertOffer = DB.raw.prepare("INSERT INTO offers(id,name,url,network_id) VALUES(?,?,?,?)");
      for (const { id, name, state, group, archive } of fixture) {
        insertEntity.run(id, name, state, group, archive);
        if (entity === "networks") insertOffer.run(id + 100, `Offer ${id}`, "https://workbench.test/", String(id));
      }
      const query = vi.fn(async () => ({
        data: fixture.flatMap(({ id, clicks }) =>
          clicks === null
            ? []
            : [{ [aeColumn]: String(entity === "networks" ? id + 100 : id), clicks: String(clicks) }],
        ),
      }));
      const params = workbenchParams();
      params.set("q", "  Match  ");
      params.set("state", "active");
      params.set("group", "Paid");
      return { query, params };
    }

    it("sorts all matching rows numerically with stable ties before slicing into pages", async () => {
      const { query, params } = seedWorkbench();
      const ones = Array.from({ length: 21 }, (_, index) => String(index + 6));
      const getPage = async (order: string, offset: number) => {
        const pageParams = new URLSearchParams(params);
        for (const [key, value] of Object.entries({ sort: "clicks", order, limit: "25", offset: String(offset) })) {
          pageParams.set(key, value);
        }
        const response = await workbenchRequest(`/api/admin/${entity}?${pageParams}`, { query });
        const body = (await response.json()) as { total: number; rows: { id: string }[] };
        expect(response.status, JSON.stringify(body)).toBe(200);
        expect(body.total).toBe(26);
        return body.rows.map((row) => String(row.id));
      };

      for (const [direction, expected] of [
        ["asc", ["2", "4", ...ones, "1", "3", "5"]],
        ["desc", ["5", "1", "3", ...ones, "2", "4"]],
      ] as const) {
        expect(await getPage(direction, 0)).toEqual(expected.slice(0, 25));
        expect(await getPage(direction, 25)).toEqual(expected.slice(25));
      }
    });

    it("totals the full filtered result and isolates filter results in the same date window", async () => {
      const { query, params } = seedWorkbench();
      const readReport = async () => {
        const separator = report.endsWith("?") ? "" : "&";
        const response = await workbenchRequest(`/api/report${report}${separator}${params}`, { query });
        expect(response.status).toBe(200);
        const body = (await response.json()) as { rows: Record<string, unknown>[] };
        return body.rows;
      };
      const rows = await readReport();
      expect(rows.reduce((sum, row) => sum + Number(row.clicks), 0)).toBe(35);
      expect(rows.every((row) => Number(row[dimension]) >= 1 && Number(row[dimension]) <= 26)).toBe(true);
      params.set("q", "Other");
      expect((await readReport()).map((row) => row[dimension])).toEqual(["27"]);
      params.set("q", "No matching entity");
      expect(await readReport()).toEqual([]);
      params.set("q", "Match");
      expect((await readReport()).reduce((sum, row) => sum + Number(row.clicks), 0)).toBe(35);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  it("rejects invalid windows and leaves metric sorting unavailable to other entity types", async () => {
    const query = vi.fn();
    const range = workbenchParams();
    for (const path of [
      "/api/admin/sources?sort=clicks&since_iso=invalid",
      "/api/admin/networks?sort=clicks&since_iso=2026-11-02T00%3A00%3A00Z&until_iso=2026-11-01T00%3A00%3A00Z",
      "/api/admin/networks?sort=clicks&since_iso=2026-02-30T00%3A00%3A00Z",
      "/api/report/over?entity_scope=sources&dim=country&metrics=1",
      "/api/report/networks?entity_scope=sources",
      `/api/admin/campaigns?sort=clicks&${range}`,
    ]) {
      expect((await workbenchRequest(path, { query })).status, path).toBe(400);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("rechecks D1 membership with cached clicks and bypasses that cache on fresh requests", async () => {
    DB.raw.exec(`
      INSERT INTO networks(id,name,group_name) VALUES (1,'First','Paid'),(2,'Second','Paid'),(3,'Third','Other');
      INSERT INTO offers(id,name,url,network_id) VALUES (10,'Offer','https://workbench.test/','1');
    `);
    const query = vi.fn(async () => ({ data: [{ blob2: "10", clicks: 7 }] }));
    const range = workbenchParams();
    const list = `/api/admin/networks?sort=clicks&group=Paid&${range}`;
    const report = `/api/report/networks?entity_scope=networks&group=Paid&${range}`;
    const read = async (path: string) => {
      const res = await workbenchRequest(path, { query });
      expect(res.status).toBe(200);
      return (await res.json()) as { rows: { id?: string; networkId?: string; clicks?: number }[]; total?: number };
    };
    expect((await read(list)).rows.map((row) => row.id)).toEqual(["1", "2"]);
    expect((await read(report)).rows).toContainEqual(expect.objectContaining({ networkId: "1", clicks: 7 }));
    expect(query).toHaveBeenCalledTimes(1);
    expect(KV.put).toHaveBeenCalledWith(expect.any(String), expect.any(String), { expirationTtl: 60 });

    DB.raw.exec("UPDATE offers SET network_id='2' WHERE id=10; UPDATE networks SET group_name='Other' WHERE id=1");
    const changed = await read(list);
    expect(changed.total).toBe(1);
    expect(changed.rows.map((row) => row.id)).toEqual(["2"]);
    expect((await read(report)).rows).toEqual([expect.objectContaining({ networkId: "2", clicks: 7 })]);
    expect(query).toHaveBeenCalledTimes(1);

    query.mockResolvedValue({ data: [{ blob2: "10", clicks: 13 }] });
    expect((await read(`${report}&fresh=1`)).rows).toEqual([expect.objectContaining({ networkId: "2", clicks: 13 })]);
    expect(query).toHaveBeenCalledTimes(2);
    await read(`${list}&fresh=1`);
    expect(query).toHaveBeenCalledTimes(3);
    await read(list.replace("2026-11-02", "2026-11-03"));
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("rejects oversized matching sets before querying analytics", async () => {
    DB.raw.exec(`WITH RECURSIVE counter(n) AS (
      SELECT 1 UNION ALL SELECT n+1 FROM counter WHERE n < 20001
    ) INSERT INTO sources(id,name) SELECT n,'Bulk ' || n FROM counter`);
    const query = vi.fn();
    const response = await workbenchRequest("/api/admin/sources?sort=clicks", { query });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: "more than 20000 matching entities; narrow the filters" });
    expect(query).not.toHaveBeenCalled();
  });

  it("returns a fixed error for upstream failures on workbench sort and report paths", async () => {
    DB.raw.exec("INSERT INTO sources(id,name) VALUES (1,'Source'); INSERT INTO networks(id,name) VALUES (1,'Network')");
    const query = vi.fn().mockRejectedValue(new Error("private upstream error details"));
    for (const path of [
      "/api/admin/sources?sort=clicks",
      "/api/admin/networks?sort=clicks",
      "/api/report/over?entity_scope=sources&dim=sourceId&metrics=1",
      "/api/report/networks?entity_scope=networks",
    ]) {
      const res = await workbenchRequest(path, { query });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ error: "workbench metrics unavailable; retry" });
    }
  });

  it("uses the same window, conversion status and adjusted source costs for reporting and sorting", async () => {
    const settings = defaultRuntimeSettings();
    await KV.put(
      runtimeSettingsKey(env()),
      JSON.stringify({
        ...settings,
        conversionTypes: settings.conversionTypes.map((type) =>
          type.id === "rejected" ? { ...type, includeInConversions: false, includeInRevenue: false } : type,
        ),
      }),
    );
    DB.raw.exec(`
      INSERT INTO sources(id,name,traffic_loss) VALUES (1,'First',90),(2,'Second',0),(3,'Third',0);
      INSERT INTO cost_writeback_ledger(
        basis_fingerprint,entity_id,period_from,period_until,operator,source,basis_model,clicks_count,
        total_original,total_corrected,excluded_bots_count,explicit_applied_count,
        corrections_json,aggregated_json,audit_log_fingerprint
      ) VALUES ('basis','scope','2026-11-01T00:00:00.000Z','2026-11-02T00:00:00.000Z','admin','explicit','cpc',
        10,10,20,0,10,'[]','[{"key":"1","costCorrected":20}]','audit');
      INSERT INTO conversions(conversion_id,click_id,source_id,status,conversion_type,revenue,payout,created_at) VALUES
        ('approved-1','click-a','1','approved','sale',3,1,'2026-11-01T01:00:00.000Z'),
        ('approved-2','click-b','2','approved','sale',7,2,'2026-11-01T02:00:00.000Z'),
        ('rejected-1','click-c','1','rejected','rejected',90,60,'2026-11-01T03:00:00.000Z'),
        ('outside-1','click-d','1','approved','sale',90,60,'2026-11-02T00:00:00.000Z');
    `);
    const query = vi.fn(async ({ params }: { params: { from?: string; until?: string } }) => {
      expect(params).toMatchObject({ from: WORKBENCH_SINCE, until: WORKBENCH_UNTIL });
      return {
        data: [
          { blob5: "1", clicks: 10, cost: 10 },
          { blob5: "2", clicks: 5, cost: 5 },
          { blob5: "3", clicks: 1, cost: 1.5 },
        ],
      };
    });
    const range = workbenchParams();
    const report = await workbenchRequest(`/api/report/over?dim=sourceId&entity_scope=sources&metrics=1&${range}`, {
      query,
    });
    expect(report.status).toBe(200);
    const { rows } = (await report.json()) as {
      rows: { sourceId: string; revenue: number; conversions: number; cost: number }[];
    };
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.sourceId === "1")).toMatchObject({ conversions: 1, revenue: 3, cost: 2 });
    expect(rows.find((row) => row.sourceId === "2")).toMatchObject({ conversions: 1, revenue: 7, cost: 5 });

    for (const sort of ["cost", "revenue"]) {
      const result = await workbenchRequest(`/api/admin/sources?sort=${sort}&order=desc&${range}`, { query });
      expect(result.status).toBe(200);
      const body = (await result.json()) as { rows: { id: string }[] };
      expect(body.rows.map((row) => String(row.id))).toEqual(["2", "1", "3"]);
    }
  });
});

describe("#538 批量动作（bulk-state / bulk-clone / bulk-delete）", () => {
  it("bulk-state：Campaigns/Offers 启停；启用需激活守卫，停用直接落库；已在目标状态计成功", async () => {
    // 无 Offer/Flow 的裸 campaign：启用被激活守卫拒绝。
    const bare = ((await (await call("POST", "/api/admin/campaigns", { name: "Bare" })).json()) as any).row;
    const disabled = (await (
      await call("POST", "/api/admin/campaigns/bulk-state", { ids: [bare.id], state: "inactive" })
    ).json()) as any;
    expect(disabled).toMatchObject({ ok: true, updated: 1, failed: [] }); // 已在 inactive：不写、计成功
    const rejectEnable = (await (
      await call("POST", "/api/admin/campaigns/bulk-state", { ids: [bare.id], state: "active" })
    ).json()) as any;
    expect(rejectEnable.updated).toBe(0);
    expect(rejectEnable.failed[0]).toMatchObject({ id: bare.id });
    expect(rejectEnable.failed[0].reason).toContain("Campaign requires");

    // 带有效默认 Offer 的 campaign：启用成功、状态落库。
    const offer = (
      (await (
        await call("POST", "/api/admin/offers", { name: "Bulk Offer", url: "https://offer.test/" })
      ).json()) as any
    ).row;
    const ready = (
      (await (await call("POST", "/api/admin/campaigns", { name: "Ready", default_offer_id: offer.id })).json()) as any
    ).row;
    const enabled = (await (
      await call("POST", "/api/admin/campaigns/bulk-state", { ids: [ready.id, bare.id], state: "active" })
    ).json()) as any;
    expect(enabled.updated).toBe(1);
    const readyFailure = enabled.failed.find((f: any) => f.id === ready.id);
    expect(readyFailure).toBeUndefined();
    expect(enabled.failed.some((f: any) => f.id === bare.id && f.reason.includes("Campaign requires"))).toBe(true);
    const after = (await (await call("GET", `/api/admin/campaigns/${ready.id}`)).json()) as any;
    expect(after.row.state).toBe("active");

    // 停用与参数校验。
    const deactivated = (await (
      await call("POST", "/api/admin/campaigns/bulk-state", { ids: [ready.id], state: "inactive" })
    ).json()) as any;
    expect(deactivated.updated).toBe(1);
    // #538 扩展：offers 支持 bulk-state（disable→paused / enable→active，行级隔离）。
    // 用独立的未引用 offer（默认 active）避免与 active campaign 的 default_offer 目标生命周期守卫冲突。
    const stateOffer = (
      (await (await call("POST", "/api/admin/offers", { name: "Bulk State", url: "https://s.test/" })).json()) as any
    ).row;
    const offerPaused = (await (
      await call("POST", "/api/admin/offers/bulk-state", { ids: [stateOffer.id], state: "inactive" })
    ).json()) as any;
    expect(offerPaused.ok).toBe(true);
    expect(offerPaused.updated).toBe(1);
    expect(offerPaused.failed).toEqual([]);
    const offerAfterPause = (await (await call("GET", `/api/admin/offers/${stateOffer.id}`)).json()) as any;
    expect(offerAfterPause.row.status).toBe("paused");
    const offerEnabled = (await (
      await call("POST", "/api/admin/offers/bulk-state", { ids: [stateOffer.id], state: "active" })
    ).json()) as any;
    expect(offerEnabled.updated).toBe(1);
    const offerAfterEnable = (await (await call("GET", `/api/admin/offers/${stateOffer.id}`)).json()) as any;
    expect(offerAfterEnable.row.status).toBe("active");
    // #753：停用被活跃投放引用的 Offer → 该行 failed 必须带回引用（哪个 Flow/Campaign）。
    const usedStateOffer = (
      (await (await call("POST", "/api/admin/offers", { name: "Used State", url: "https://su.test/" })).json()) as any
    ).row;
    await call("POST", "/api/admin/campaigns", {
      name: "State Ref",
      state: "active",
      default_offer_id: usedStateOffer.id,
    });
    const stateBlocked = (await (
      await call("POST", "/api/admin/offers/bulk-state", { ids: [usedStateOffer.id], state: "inactive" })
    ).json()) as any;
    expect(stateBlocked.ok).toBe(true);
    expect(stateBlocked.failed.length).toBe(1);
    expect(stateBlocked.failed[0].id).toBe(String(usedStateOffer.id));
    expect(stateBlocked.failed[0].references?.length).toBeGreaterThan(0);
    expect(stateBlocked.failed[0].references[0].campaignId).toBeDefined();
    expect(stateBlocked.failed[0].references[0].flowId).toBeDefined();
    // 不支持的 state 与空 ids 仍拒绝；不支持 bulk-state 的 domains/networks 仍拒绝。
    expect((await call("POST", "/api/admin/campaigns/bulk-state", { ids: [ready.id], state: "bogus" })).status).toBe(
      400,
    );
    expect((await call("POST", "/api/admin/campaigns/bulk-state", { ids: [], state: "active" })).status).toBe(400);
    expect((await call("POST", "/api/admin/domains/bulk-state", { ids: ["1"], state: "active" })).status).toBe(400);
  });

  it("bulk-clone：Campaigns/Offers/Landings/Sources 复制成功，缺行与不支持对象按契约失败", async () => {
    const offer = (
      (await (
        await call("POST", "/api/admin/offers", { name: "Clone Source", url: "https://clone.test/" })
      ).json()) as any
    ).row;
    const landing = (
      (await (
        await call("POST", "/api/admin/landings", { name: "Clone Landing", type: "local", html: "<p>hi</p>" })
      ).json()) as any
    ).row;
    const source = ((await (await call("POST", "/api/admin/sources", { name: "Clone Source Row" })).json()) as any).row;
    const clone = (await (
      await call("POST", "/api/admin/sources/bulk-clone", { ids: [source.id, "missing-id"] })
    ).json()) as any;
    expect(clone.updated).toBe(1);
    expect(clone.failed).toEqual([{ id: "missing-id", reason: "not found" }]);
    const list = (await (await call("GET", "/api/admin/sources?q=Clone")).json()) as any;
    expect(list.total).toBe(2);
    expect(list.rows.map((r: any) => r.name)).toEqual(expect.arrayContaining(["Clone Source Row (copy)"]));

    expect((await call("POST", "/api/admin/networks/bulk-clone", { ids: [source.id] })).status).toBe(400);
    expect((await call("POST", "/api/admin/groups/bulk-clone", { ids: [source.id] })).status).toBe(400);
    // 未命中行按行级失败返回（HTTP 200 + failed），不做整体回滚。
    const crossEntity = (await (
      await call("POST", "/api/admin/campaigns/bulk-clone", { ids: [offer.id] })
    ).json()) as any;
    expect(crossEntity.updated).toBe(0);
    expect(crossEntity.failed).toEqual([{ id: offer.id, reason: "not found" }]);
    // 复制 Offer/Landing 也走同一管线。
    const offerClone = (await (await call("POST", "/api/admin/offers/bulk-clone", { ids: [offer.id] })).json()) as any;
    expect(offerClone.updated).toBe(1);
    const landingClone = (await (
      await call("POST", "/api/admin/landings/bulk-clone", { ids: [landing.id] })
    ).json()) as any;
    expect(landingClone.updated).toBe(1);
  });

  it("bulk-delete：归档选中行、逐行冲突（在用 Offer 409）、缺行 failed 且不回滚其余", async () => {
    const offerUsed = (
      (await (await call("POST", "/api/admin/offers", { name: "Used Offer", url: "https://used.test/" })).json()) as any
    ).row;
    const offerFree = (
      (await (await call("POST", "/api/admin/offers", { name: "Free Offer", url: "https://free.test/" })).json()) as any
    ).row;
    const activeCampaign = (
      (await (
        await call("POST", "/api/admin/campaigns", {
          name: "Active Ref",
          state: "active",
          default_offer_id: offerUsed.id,
        })
      ).json()) as any
    ).row;

    const bulk = (await (
      await call("POST", "/api/admin/offers/bulk-delete", { ids: [offerUsed.id, offerFree.id, "missing-id"] })
    ).json()) as any;
    expect(bulk.updated).toBe(1); // 仅 Free 归档成功
    expect(bulk.failed.length).toBe(2);
    expect(bulk.failed.find((f: any) => f.id === "missing-id")?.reason).toBe("not found");
    expect(bulk.failed.find((f: any) => f.id === offerUsed.id)?.reason).toContain("Offer");
    // #753：被活跃投放引用的失败行必须带回引用（Flow/Campaign），前端才能告诉用户停哪个。
    const usedFailure = bulk.failed.find((f: any) => f.id === offerUsed.id);
    expect(usedFailure?.references?.length).toBeGreaterThan(0);
    expect(usedFailure?.references?.[0]?.campaignId).toBeDefined();
    expect(usedFailure?.references?.[0]?.flowId).toBeDefined();
    const remaining = (await (await call("GET", "/api/admin/offers?q=Free")).json()) as any;
    expect(remaining.total).toBe(0); // 已归档不再出现在列表
    expect((await call("POST", "/api/admin/flows/bulk-delete", { ids: [activeCampaign.id] })).status).toBe(400);
  });
});

describe("#540 Sources With clicks（服务端窗口内 clicks > 0 过滤）", () => {
  function seedWithClicks() {
    DB.raw.exec(`
      INSERT INTO sources(id,name,status,group_name) VALUES (1,'Click','active','Paid'),(2,'Zero','active','Paid'),(3,'Paused Click','paused','Paid'),(4,'Other Group','active','Organic');
      INSERT INTO offers(id,name,url) VALUES (10,'O','https://o.test/');
    `);
    const query = vi.fn(async () => ({
      data: [
        { blob5: "1", clicks: "5" },
        { blob5: "3", clicks: "2" },
      ],
    }));
    return query;
  }

  it("clicks=1 只返回窗口内 clicks > 0 的 Sources，可与生命周期状态取交集，无需指标排序", async () => {
    const query = seedWithClicks();
    const range = workbenchParams();
    const all = (await (
      await workbenchRequest(`/api/admin/sources?clicks=1&sort=name&order=asc&${range}`, { query })
    ).json()) as any;
    // Click(5) 与 Paused Click(2) 有 clicks；Zero 无；分页前按 name 排序。
    expect(all.total).toBe(2);
    expect(all.rows.map((r: any) => r.id)).toEqual(["1", "3"]);

    // 与生命周期状态取交集：paused + clicks > 0 被排除。
    const andState = (await (
      await workbenchRequest(`/api/admin/sources?clicks=1&state=paused&sort=id&${range}`, { query })
    ).json()) as any;
    console.log("DEBUG andState", JSON.stringify(andState));
    expect(andState.total).toBe(1);
    expect(andState.rows.map((r: any) => r.id)).toEqual(["3"]);

    // 分页与 Σ 口径一致：limit=1 offset=1（order=asc → id 升序第二页 = Paused Click）。
    const page1 = (await (
      await workbenchRequest(`/api/admin/sources?clicks=1&limit=1&offset=1&sort=id&order=asc&${range}`, { query })
    ).json()) as any;
    expect(page1.total).toBe(2);
    expect(page1.rows.map((r: any) => r.id)).toEqual(["3"]);
  });

  it("clicks=1 缺省窗口沿用默认窗口（与指标排序同契约）；非法窗口 400；AE 失败 502；非 Sources 忽略", async () => {
    const query = seedWithClicks();
    // 无 since/until：与 sources 指标排序一致，工作台窗口取默认值，不 400。
    const defaulted = await workbenchRequest("/api/admin/sources?clicks=1", { query });
    expect(defaulted.status).toBe(200);
    expect(((await defaulted.json()) as any).total).toBe(2);
    expect((await workbenchRequest("/api/admin/sources?clicks=1&since_iso=invalid", { query })).status).toBe(400);
    const failing = vi.fn().mockRejectedValue(new Error("ae down"));
    const up = await workbenchRequest(`/api/admin/sources?clicks=1&${workbenchParams()}`, { query: failing });
    expect(up.status).toBe(502);
    // networks 不受 clicks 影响（参数被忽略，走原列表路径）。
    DB.raw.exec("INSERT INTO networks(id,name) VALUES (5,'Net')");
    const net = await workbenchRequest(`/api/admin/networks?clicks=1`, { query });
    expect(net.status).toBe(200);
    expect(((await net.json()) as any).total).toBe(1);
  });
});

describe("#552 Groups 占用计数", () => {
  it("列表随行下发 occupancy（总占用 + 按类型分解）；真实 0；归档后引用归零", async () => {
    await call("POST", "/api/admin/groups", { name: "Occupied Group" });
    await call("POST", "/api/admin/groups", { name: "Empty Group" });
    const c1 = (await (
      await call("POST", "/api/admin/campaigns", { name: "GC1", group_name: "Occupied Group" })
    ).json()) as any;
    await call("POST", "/api/admin/offers", { name: "GO1", url: "https://occ.test/", group_name: "Occupied Group" });
    await call("POST", "/api/admin/sources", { name: "GS1", group_name: "Occupied Group" });

    const list = (await (await call("GET", "/api/admin/groups")).json()) as any;
    const occupied = list.rows.find((r: any) => r.name === "Occupied Group");
    expect(occupied.occupancy).toEqual({
      total: 3,
      byEntity: expect.objectContaining({ campaigns: 1, offers: 1, sources: 1 }),
    });
    const empty = list.rows.find((r: any) => r.name === "Empty Group");
    expect(empty.occupancy).toEqual({ total: 0, byEntity: expect.any(Object) });

    // 归档其中一个引用 → 占用随之归零。
    await call("DELETE", `/api/admin/campaigns/${c1.row.id}`);
    const after = (await (await call("GET", "/api/admin/groups")).json()) as any;
    const occupiedAfter = after.rows.find((r: any) => r.name === "Occupied Group");
    expect(occupiedAfter.occupancy.total).toBe(2);
    expect(occupiedAfter.occupancy.byEntity.campaigns).toBe(0);
  });
});

describe("#544 Offer CSV 批量导入（K4）", () => {
  it("dry-run 只校验不写；update-or-create 幂等；逐行失败原因", async () => {
    const net = (await (await call("POST", "/api/admin/networks", { name: "Net A" })).json()) as any;
    const rows = [
      { name: "Imp 1", url: "https://i1.test/" },
      { name: "Imported Offer Two", url: "https://i2.test/", network_id: net.row.id },
      { name: "", url: "https://bad.test/" },
    ];
    const dry = await call("POST", "/api/admin/offers/import", { rows, dryRun: true });
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as any;
    expect(dryBody).toMatchObject({
      ok: true,
      valid: 2,
      inserted: 0,
      updated: 0,
      skipped: [],
      dryRun: true,
      total: 3,
    });
    expect(dryBody.failed[0]).toMatchObject({ index: 2 });
    expect(dryBody.failed[0].reason).toContain("name");

    const commit = (await (await call("POST", "/api/admin/offers/import", { rows, dryRun: false })).json()) as any;
    expect(commit.inserted).toBe(2);
    expect(commit.updated).toBe(0);
    expect(commit.failed.length).toBe(1);
    const list = (await (await call("GET", "/api/admin/offers?q=Imp")).json()) as any;
    expect(list.total).toBe(2);

    // 幂等：重复导入同键行 → update-or-create（已存在 → update，不重复新建）。
    const again = (await (
      await call("POST", "/api/admin/offers/import", {
        rows: [{ name: "Imp 1", url: "https://i1.test/" }],
        dryRun: false,
      })
    ).json()) as any;
    expect(again.inserted).toBe(0);
    expect(again.updated).toBe(1);
    expect(again.skipped).toEqual([]);

    // 参数护栏。
    expect((await call("POST", "/api/admin/offers/import", { rows: [] })).status).toBe(400);
    expect(
      (await call("POST", "/api/admin/offers/import", { rows: Array.from({ length: 5001 }, () => ({})) })).status,
    ).toBe(400);
    expect((await call("POST", "/api/admin/landings/import", { rows: [{ name: "x" }] })).status).toBe(404);
  });
});

describe("#544 Offer CSV 批量导入 upsert（W-E E1）", () => {
  const IMPORT = "/api/admin/offers/import";
  async function importUp(path: string, rows: unknown[], dryRun = false) {
    const res = await call("POST", path, { rows, dryRun });
    return { status: res.status, body: (await res.json()) as any };
  }
  async function offerByName(name: string) {
    return DB.prepare("SELECT id,url,status,network_id FROM offers WHERE name=? AND archived_at IS NULL")
      .bind(name)
      .first();
  }

  it("update-or-create：新建 + 更新同 key 行；dry-run 只校验不写", async () => {
    const net = (await (await call("POST", "/api/admin/networks", { name: "Upsert Net" })).json()) as any;
    // 先手动建一个已存在的 Offer，验证同名同 network 走更新路径。
    const pre = (await (
      await call("POST", "/api/admin/offers", { name: "Exist", url: "https://old.test/", network_id: net.row.id })
    ).json()) as any;
    expect(pre.status ? pre.status : undefined).toBeUndefined(); // ok:true row

    const rows = [
      { name: "Exist", url: "https://new.test/", network_id: net.row.id }, // 已存在 → update
      { name: "Brand New", url: "https://b.test/" }, // 不存在 → create
      { name: "", url: "https://bad.test/" }, // 非法 → failed
      { name: "Evil", url: "ftp://x.test/" }, // URL 非法 → failed
    ];
    const dry = await importUp(IMPORT, rows, true);
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({
      ok: true,
      total: 4,
      valid: 2,
      inserted: 0,
      updated: 0,
      skipped: [],
      dryRun: true,
    });
    expect(dry.body.failed.length).toBe(2);

    const commit = await importUp(IMPORT, rows, false);
    expect(commit.status).toBe(200);
    expect(commit.body).toMatchObject({ ok: true, total: 4, valid: 2, inserted: 1, updated: 1 });
    expect(commit.body.failed.length).toBe(2);

    // 已存在 Offer 更新生效（url 被替换，名字保持同一行）。
    const existing = await offerByName("Exist");
    expect(existing.url).toBe("https://new.test/");
    // 新 Offer 已创建。
    expect(await offerByName("Brand New")).toMatchObject({ status: "active" });
    // 失败行的原因回执。
    expect(commit.body.failed.map((f: any) => f.index)).toEqual([2, 3]);
  });

  it("PARTIAL 更新：CSV 未提供的非核心列保留现值（payout/currency/offer_type/cap/notes 不被重置）", async () => {
    const net = (await (await call("POST", "/api/admin/networks", { name: "Partial Net" })).json()) as any;
    // 手动建一个带非默认值的 Offer（含独立目标守卫要求的有效 URL）。
    const pre = (await (
      await call("POST", "/api/admin/offers", {
        name: "Partial",
        url: "https://p.test/",
        network_id: net.row.id,
        currency: "EUR",
        payout: 12.5,
        offer_type: "redirect",
        daily_cap: 500,
        total_cap: 1000,
        notes: "keep me",
        group_name: "G1",
      })
    ).json()) as any;
    expect(pre.ok).toBe(true);

    // CSV 行只提供 name/url/status/network_id，不含任何非核心列。
    const commit = await importUp(
      IMPORT,
      [{ name: "Partial", url: "https://p2.test/", network_id: net.row.id, status: "paused" }],
      false,
    );
    expect(commit.status).toBe(200);
    expect(commit.body).toMatchObject({ ok: true, inserted: 0, updated: 1 });
    expect(commit.body.failed).toEqual([]);

    const row = await DB.prepare(
      "SELECT currency,payout,offer_type,daily_cap,total_cap,notes,group_name,status,url FROM offers WHERE name=? AND network_id=? AND archived_at IS NULL",
    )
      .bind("Partial", net.row.id)
      .first();
    // 未提供的列保留现值，不被重置为默认值。
    expect(row).toMatchObject({
      currency: "EUR",
      payout: 12.5,
      offer_type: "redirect",
      daily_cap: 500,
      total_cap: 1000,
      notes: "keep me",
      group_name: "G1",
    });
    // 明确提供的列被更新。
    expect(row.status).toBe("paused");
    expect(row.url).toBe("https://p2.test/");
  });

  it("行级校验与幂等：status 枚举、行内同 key 重复 skip、非法行不阻塞其余", async () => {
    const rows = [
      { name: "DupKey", url: "https://d.test/" },
      { name: "DupKey", url: "https://d2.test/" }, // 行内同 key → skipped
      { name: "BadStatus", url: "https://b.test/", status: "bogus" }, // failed
      { name: "Good", url: "https://g.test/", status: "paused" },
    ];
    const commit = await importUp(IMPORT, rows, false);
    expect(commit.status).toBe(200);
    expect(commit.body).toMatchObject({ ok: true, inserted: 2, updated: 0 });
    expect(commit.body.skipped).toEqual([{ index: 1, reason: "duplicate within file (skip)" }]);
    expect(commit.body.failed[0].index).toBe(2);
    expect(commit.body.failed[0].reason).toContain("active|paused|archived");
    // 再次导入同批：全部已存在 → update，不再重复新建。
    const again = await importUp(IMPORT, rows, false);
    expect(again.body).toMatchObject({ ok: true, inserted: 0, updated: 2 });
  });

  it("参数护栏与权限：空数组 / 超上限 400；非 offers 路径 404；未鉴权 401", async () => {
    expect((await call("POST", IMPORT, { rows: [] })).status).toBe(400);
    expect(
      (
        await call("POST", IMPORT, {
          rows: Array.from({ length: 5001 }, () => ({ name: "x", url: "https://x.test/" })),
        })
      ).status,
    ).toBe(400);
    expect((await call("POST", "/api/admin/landings/import", { rows: [{ name: "x" }] })).status).toBe(404);
    const anon = await app.request(
      IMPORT,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows: [{ name: "x", url: "https://x.test/" }] }),
      },
      env(),
    );
    expect(anon.status).toBe(401);
  });

  it("filters offers by ?landing= matching readLandingOfferCounts (#537)", async () => {
    DB.raw.exec(`
      INSERT INTO offers(id, name, url, status) VALUES (801, 'Offer A', 'https://a.example/', 'active'), (802, 'Offer B', 'https://b.example/', 'active');
      INSERT INTO landings(id, name, type, html, state) VALUES (901, 'LP 1', 'local', '<a href="{offer}">go</a>', 'active');
      INSERT INTO campaigns(id, name, state, domain_id) VALUES (701, 'Camp 1', 'inactive', NULL);
      INSERT INTO flows(id, name, campaign_id, landing_id, offer_id, state) VALUES (601, 'Flow 1', '701', '901', '801', 'active');
    `);
    const res = await call("GET", "/api/admin/offers?landing=901");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; total: number; rows: Array<{ id: string }> };
    expect(body.ok).toBe(true);
    expect(body.total).toBe(1);
    expect(body.rows.map((r) => r.id)).toEqual(["801"]);
  });
});
