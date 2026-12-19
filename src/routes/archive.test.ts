// archive.test.ts —— F7 #7 软删除/恢复/永久删除/保留期（真实 SQLite + migration 0014）。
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
    get: vi.fn(async (key: string) => store.get(key) ?? null),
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

async function call(method: string, path: string, body?: unknown, auth = true) {
  return app.request(
    path,
    {
      method,
      headers: { ...(auth ? AUTH.headers : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env(),
  );
}

const OFFER = { name: "Offer A", url: "https://example.com/a", payout: 12.5 };

async function create(name: string, body: unknown): Promise<any> {
  const res = await call("POST", `/api/admin/${name}`, body);
  expect(res.status).toBe(201);
  return ((await res.json()) as any).row;
}

async function list(name: string): Promise<any[]> {
  return ((await (await call("GET", `/api/admin/${name}`)).json()) as any).rows;
}

async function archived(name: string): Promise<any[]> {
  const res = await call("GET", `/api/admin/archive?entity=${name}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as any).rows;
}

describe("归档生命周期", () => {
  it("restores a paired Flow as inactive so stale targets require explicit validated activation", async () => {
    DB.raw.exec(
      "INSERT INTO flows(id,name,state,offer_id,archived_at) VALUES(99,'Legacy','active','999','2026-11-01')",
    );
    const restored = await call("POST", "/api/admin/archive/flows/99/restore");
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as { row: { state: string } }).row.state).toBe("inactive");
  });
  it("DELETE = 归档：默认列表/详情隐藏，Archive 可见；恢复后回到列表", async () => {
    const row = await create("offers", OFFER);

    const del = await call("DELETE", `/api/admin/offers/${row.id}`);
    expect(del.status).toBe(200);
    expect(((await del.json()) as any).archived).toBe(true);

    expect(await list("offers")).toHaveLength(0);
    expect((await call("GET", `/api/admin/offers/${row.id}`)).status).toBe(404);
    expect((await call("PUT", `/api/admin/offers/${row.id}`, OFFER)).status).toBe(404);
    expect((await call("DELETE", `/api/admin/offers/${row.id}`)).status).toBe(404);

    const rows = await archived("offers");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: row.id, name: "Offer A" });
    expect(rows[0].archived_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const restored = await call("POST", `/api/admin/archive/offers/${row.id}/restore`);
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as any).restored).toBe(true);
    expect(await list("offers")).toHaveLength(1);
    expect(await archived("offers")).toHaveLength(0);
    // 恢复后重建点击缓存
    expect(KV.__store.has(`offer:${row.id}`)).toBe(true);
  });

  it("永久删除只对归档行生效；未知实体 400", async () => {
    const row = await create("offers", OFFER);
    expect((await call("DELETE", `/api/admin/archive/offers/${row.id}`)).status).toBe(404);

    await call("DELETE", `/api/admin/offers/${row.id}`);
    const purge = await call("DELETE", `/api/admin/archive/offers/${row.id}`);
    expect(purge.status).toBe(200);
    expect(((await purge.json()) as any).purged).toBe(true);
    expect(await archived("offers")).toHaveLength(0);

    expect((await call("GET", "/api/admin/archive?entity=nope")).status).toBe(400);
    expect((await call("POST", "/api/admin/archive/nope/x/restore")).status).toBe(400);
  });

  it("Delete all archive 清空全部对象归档", async () => {
    const offer = await create("offers", OFFER);
    const campaign = await create("campaigns", { name: "C" });
    await call("DELETE", `/api/admin/offers/${offer.id}`);
    await call("DELETE", `/api/admin/campaigns/${campaign.id}`);
    // 模拟归档时 KV 删除失败的残留键：Delete all 必须兜底清掉。
    KV.__store.set(`offer:${offer.id}`, "stale");

    const res = await call("DELETE", "/api/admin/archive");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.purged.offers).toBe(1);
    expect(body.purged.campaigns).toBe(1);
    expect(await archived("offers")).toHaveLength(0);
    expect(await archived("campaigns")).toHaveLength(0);
    expect(KV.__store.has(`offer:${offer.id}`)).toBe(false);
    // campaign 永久删除后保留墓碑，旧链接不会因缺键 fail-open。
    expect(JSON.parse(KV.__store.get(`campaign:${campaign.id}`)).state).toBe("archived");
  });

  it("保留期：0 = 保留全部归档；>0 清理超过期限的行", async () => {
    const row = await create("offers", OFFER);
    await call("DELETE", `/api/admin/offers/${row.id}`);
    DB.raw
      .prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)")
      .run(JSON.stringify({ archiveRetentionDays: 0 }));

    const kept = await call("GET", "/api/admin/archive?entity=offers");
    const keptBody = (await kept.json()) as any;
    expect(keptBody.retentionDays).toBe(0);
    expect(keptBody.purged).toBe(0);
    expect(keptBody.rows).toHaveLength(1);

    // GET /api/admin/archive 为纯只读，不会自动清理过期行；需显式 POST /purge-expired。
    DB.raw.prepare("UPDATE offers SET archived_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", row.id);
    DB.raw
      .prepare("UPDATE app_settings SET value = ? WHERE key = 'system'")
      .run(JSON.stringify({ archiveRetentionDays: 30 }));
    const readonlyRes = await call("GET", "/api/admin/archive?entity=offers");
    const readonlyBody = (await readonlyRes.json()) as any;
    expect(readonlyBody.retentionDays).toBe(30);
    expect(readonlyBody.purged).toBe(0);
    expect(readonlyBody.rows).toHaveLength(1);

    const purgeRes = await call("POST", "/api/admin/archive/purge-expired");
    const purgeBody = (await purgeRes.json()) as any;
    expect(purgeRes.status).toBe(200);
    expect(purgeBody.retentionDays).toBe(30);
    expect(purgeBody.purged).toBe(1);

    const afterRes = await call("GET", "/api/admin/archive?entity=offers");
    const afterBody = (await afterRes.json()) as any;
    expect(afterBody.rows).toHaveLength(0);
  });

  // #32：结构非法（null/数组/缺字段）与解析失败同样 fail-closed；
  // archived_at 设为 2020 才能证明“跳过清理”，否则默认 60 天本来也不会删。
  for (const raw of ["{not-json", "null", "[]", "{}", JSON.stringify({ foo: 1 })]) {
    it(`System 设置损坏（${raw}）时跳过自动清理（fail-closed）`, async () => {
      const row = await create("offers", OFFER);
      await call("DELETE", `/api/admin/offers/${row.id}`);
      DB.raw.prepare("UPDATE offers SET archived_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", row.id);
      DB.raw.prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)").run(raw);

      const res = await call("POST", "/api/admin/archive/purge-expired");
      const body = (await res.json()) as any;
      expect(body.retentionDays).toBeNull();
      expect(body.purged).toBe(0);
      const list = await call("GET", "/api/admin/archive?entity=offers");
      expect(((await list.json()) as any).rows).toHaveLength(1);
    });
  }

  it("Archive POST /purge-expired 自愈补写 campaign 墓碑", async () => {
    const campaign = await create("campaigns", { name: "C" });
    await call("DELETE", `/api/admin/campaigns/${campaign.id}`);
    KV.__store.delete(`campaign:${campaign.id}`);

    const readonlyList = await archived("campaigns");
    expect(readonlyList).toHaveLength(1);
    expect(KV.__store.has(`campaign:${campaign.id}`)).toBe(false);

    await call("POST", "/api/admin/archive/purge-expired");
    expect(JSON.parse(KV.__store.get(`campaign:${campaign.id}`)).state).toBe("archived");
  });

  it("自愈只处理归档 campaign：活跃 campaign 不被写墓碑", async () => {
    const active = await create("campaigns", { name: "Active" });
    const archivedOne = await create("campaigns", { name: "Archived" });
    await call("DELETE", `/api/admin/campaigns/${archivedOne.id}`);
    // 模拟两者 KV 都缺失：自愈应只补归档行。
    KV.__store.delete(`campaign:${active.id}`);
    KV.__store.delete(`campaign:${archivedOne.id}`);

    await call("POST", "/api/admin/archive/purge-expired");
    expect(KV.__store.has(`campaign:${active.id}`)).toBe(false);
    expect(JSON.parse(KV.__store.get(`campaign:${archivedOne.id}`)).state).toBe("archived");
  });

  it("Delete all 与并发 restore 竞争：恢复成功的行不再清缓存", async () => {
    const offer = await create("offers", OFFER);
    await call("DELETE", `/api/admin/offers/${offer.id}`);
    KV.__store.set(`offer:${offer.id}`, "stale");

    // 在 DELETE 执行前把行恢复为活跃态，模拟 SELECT 与 DELETE 之间的并发 restore。
    const racyDb = {
      prepare(sql: string) {
        const stmt = DB.prepare(sql);
        if (!sql.startsWith("DELETE FROM offers WHERE id = ?")) return stmt;
        return {
          bind(...params: unknown[]) {
            const bound = stmt.bind(...params);
            return {
              run: async () => {
                DB.raw.prepare("UPDATE offers SET archived_at = NULL WHERE id = ?").run(offer.id);
                return bound.run();
              },
              all: () => bound.all(),
              first: () => bound.first(),
            };
          },
        };
      },
    };

    const res = await app.request("/api/admin/archive", { method: "DELETE", headers: AUTH.headers }, {
      DB: racyDb,
      ADMIN_JWT_SECRET: SECRET,
      DOMAIN_CONFIG_CACHE: KV,
    } as any);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).purged.offers).toBe(0);
    // 行已被 restore，条件删除 changes=0，缓存键不能被误删。
    expect(KV.__store.get(`offer:${offer.id}`)).toBe("stale");
    expect(await list("offers")).toHaveLength(1);
  });

  it("flow 归档后不再进入 campaign 的 KV 快照", async () => {
    const campaign = await create("campaigns", { name: "C" });
    const flow = await create("flows", { campaign_id: campaign.id, name: "F1", state: "inactive", is_default: 1 });
    const otherFlow = await create("flows", { campaign_id: campaign.id, name: "F2", state: "inactive" });
    const key = `flows:${campaign.id}`;
    const before = KV.__store.get(key);
    expect(
      JSON.parse(before)
        .map((entry: { flowId: string }) => entry.flowId)
        .sort(),
    ).toEqual([flow.id, otherFlow.id].sort());

    const blocked = await call("DELETE", `/api/admin/flows/${flow.id}`);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ referencedBy: [campaign.id] });
    expect(KV.__store.get(key)).toBe(before);

    const detached = await call("DELETE", `/api/admin/flows/${flow.id}/attach/${campaign.id}`);
    expect(detached.status).toBe(200);

    const archived = await call("DELETE", `/api/admin/flows/${flow.id}`);
    expect(archived.status).toBe(200);
    expect(await archived.json()).toMatchObject({ archived: true });
    expect(JSON.parse(KV.__store.get(key)).map((entry: { flowId: string }) => entry.flowId)).toEqual([otherFlow.id]);
  });

  it("campaign 归档写墓碑、恢复为 inactive 并重建 flow 快照、永久删除仍留墓碑", async () => {
    const campaign = await create("campaigns", { name: "C" });
    const flow = await create("flows", { campaign_id: campaign.id, name: "F1", state: "inactive", is_default: 1 });
    const config = () => JSON.parse(KV.__store.get(`campaign:${campaign.id}`));

    await call("DELETE", `/api/admin/campaigns/${campaign.id}`);
    // 点击侧对缺失键 fail-open，因此归档必须留墓碑而不是删键。
    expect(config().state).toBe("archived");
    expect(KV.__store.has(`flows:${campaign.id}`)).toBe(false);

    expect((await call("POST", `/api/admin/archive/campaigns/${campaign.id}/restore`)).status).toBe(200);
    expect(config().state).toBe("inactive");
    // 恢复必须重建 flow 快照，否则默认 flow/权重/落地页决策静默丢失。
    expect(JSON.parse(KV.__store.get(`flows:${campaign.id}`)).map((f: any) => f.flowId)).toContain(flow.id);

    await call("DELETE", `/api/admin/campaigns/${campaign.id}`);
    await call("DELETE", `/api/admin/archive/campaigns/${campaign.id}`);
    expect(KV.__store.has(`campaign:${campaign.id}`)).toBe(true);
    expect(config().state).toBe("archived");
  });

  it("归档接口要求管理员鉴权且 no-store", async () => {
    expect((await call("GET", "/api/admin/archive?entity=offers", undefined, false)).status).toBe(401);
    expect((await call("DELETE", "/api/admin/archive", undefined, false)).status).toBe(401);

    const res = await call("GET", "/api/admin/archive?entity=offers");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("writes archive.delete and archive.clear to admin_logs", async () => {
    const offer1 = await create("offers", OFFER);
    const offer2 = await create("offers", { ...OFFER, name: "Offer B" });
    await call("DELETE", `/api/admin/offers/${offer1.id}`);
    await call("DELETE", `/api/admin/offers/${offer2.id}`);

    const delOne = await call("DELETE", `/api/admin/archive/offers/${offer1.id}`);
    expect(delOne.status).toBe(200);

    const clearAll = await call("DELETE", "/api/admin/archive");
    expect(clearAll.status).toBe(200);

    const rows = (
      await DB.prepare(
        "SELECT category, entity_type, entity_id, action, metadata FROM admin_logs WHERE category = 'maintenance' ORDER BY id ASC",
      ).all()
    ).results as Array<{
      category: string;
      entity_type: string;
      entity_id: string;
      action: string;
      metadata: string;
    }>;

    expect(rows.map((r) => r.action)).toEqual(["archive.delete", "archive.clear"]);
    expect(rows[0]).toMatchObject({
      category: "maintenance",
      entity_type: "offers",
      entity_id: String(offer1.id),
      action: "archive.delete",
    });
    expect(JSON.parse(rows[0].metadata)).toMatchObject({ actor: "admin", entityType: "offers" });
    expect(rows[1]).toMatchObject({
      category: "maintenance",
      entity_type: "archive",
      entity_id: "all",
      action: "archive.clear",
    });
    expect(JSON.parse(rows[1].metadata)).toMatchObject({ actor: "admin", purgedTotal: 1 });
  });

  it("supports limit/offset pagination, total count, skip_purge=1, and lightweight /counts", async () => {
    const created: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const row = await create("offers", { ...OFFER, name: `Offer ${i}` });
      await call("DELETE", `/api/admin/offers/${row.id}`);
      DB.raw.prepare("UPDATE offers SET archived_at = ? WHERE id = ?").run(`2026-11-01T00:00:0${i}.000Z`, row.id);
      created.push(String(row.id));
    }

    const page1Res = await call("GET", "/api/admin/archive?entity=offers&limit=2&offset=0&skip_purge=1");
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as any;
    expect(page1.total).toBe(5);
    expect(page1.limit).toBe(2);
    expect(page1.offset).toBe(0);
    expect(page1.purged).toBe(0);
    expect(page1.rows.map((r: any) => String(r.id))).toEqual([created[4], created[3]]);

    const page2Res = await call("GET", "/api/admin/archive?entity=offers&limit=2&offset=2&skip_purge=1");
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as any;
    expect(page2.total).toBe(5);
    expect(page2.rows.map((r: any) => String(r.id))).toEqual([created[2], created[1]]);

    // skip_purge=1 does not purge expired items even when retentionDays > 0
    DB.raw.prepare("UPDATE offers SET archived_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(created[0]);
    const skipped = (await (await call("GET", "/api/admin/archive?entity=offers&limit=2&skip_purge=1")).json()) as any;
    expect(skipped.purged).toBe(0);
    expect(skipped.total).toBe(5);

    const countsRes = await call("GET", "/api/admin/archive/counts");
    expect(countsRes.status).toBe(200);
    const countsBody = (await countsRes.json()) as any;
    expect(countsBody.ok).toBe(true);
    expect(countsBody.counts.offers).toBe(5);

    expect((await call("GET", "/api/admin/archive?entity=offers&limit=0")).status).toBe(400);
    expect((await call("GET", "/api/admin/archive?entity=offers&offset=-1")).status).toBe(400);
  });
});

// #209：alternate 写路径（归档/恢复/永久删除）× landing 引用 campaign 的 flows 快照。
// guard 只拦截「活跃引用」的 landing 归档；inactive flow 的引用允许归档，而这部分
// campaign 的快照在编辑路径由 syncLandingFlowVersions 重发布——alternate 路径缺同款
// 失效调用时，快照里的 landing 运行时版本（flowVersionId）会陈旧，且 repair cron 的
// flows kind 只修「缺失键」不修陈旧内容，无收敛兜底。
describe("#209 landing 生命周期 × 引用 campaign 快照", () => {
  /** 独立模式 flow（inactive）经 landing pool 引用 landing 1；
   * 借 flows POST 触发首次快照发布，校验运行时版本已挂载。 */
  async function landingReferenceFixture() {
    DB.raw.exec(`
      INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.example');
      INSERT INTO landings(id,name,html) VALUES(1,'Landing','<a href="{offer}">Buy</a>');
      INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Campaign','1');
      INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,schema_revision)
        VALUES(1,'1','F','inactive','independent','r1');
      INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES('1','1',100,0);
      INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES('1','1',100,0);
    `);
    const res = await call("POST", "/api/admin/flows", { campaign_id: "1", name: "Trigger", state: "inactive" });
    expect(res.status).toBe(201);
    const snapshot = () => JSON.parse(KV.__store.get("flows:1")) as any[];
    const flowEntry = () => snapshot().find((f) => f.flowId === "1");
    expect(flowEntry()?.flowVersionId).toBeTruthy();
    return { flowEntry };
  }

  it("landing 归档重发布引用 campaign 的 flows 快照（inactive 引用尾部）", async () => {
    const { flowEntry } = await landingReferenceFixture();
    KV.put.mockClear();

    const del = await call("DELETE", "/api/admin/landings/1");
    expect(del.status).toBe(200);

    // 失效调用缺失即红：归档必须与编辑路径（syncOfferCache→syncLandingFlowVersions）同语义。
    expect(KV.put.mock.calls.some((c: unknown[]) => c[0] === "flows:1")).toBe(true);
    // 语义：已归档 landing 不再向快照提供运行时版本。
    expect(flowEntry()?.flowVersionId).toBeNull();
  });

  it("landing 恢复重建引用 campaign 的 flows 快照", async () => {
    const { flowEntry } = await landingReferenceFixture();
    await call("DELETE", "/api/admin/landings/1");
    KV.put.mockClear();

    const restored = await call("POST", "/api/admin/archive/landings/1/restore");
    expect(restored.status).toBe(200);

    expect(KV.put.mock.calls.some((c: unknown[]) => c[0] === "flows:1")).toBe(true);
    expect(flowEntry()?.flowVersionId).toBeTruthy();
  });

  it("landing 永久删除后重发布引用 campaign 的 flows 快照", async () => {
    const { flowEntry } = await landingReferenceFixture();
    await call("DELETE", "/api/admin/landings/1");
    KV.put.mockClear();

    const purge = await call("DELETE", "/api/admin/archive/landings/1");
    expect(purge.status).toBe(200);

    expect(KV.put.mock.calls.some((c: unknown[]) => c[0] === "flows:1")).toBe(true);
    // 语义：悬空引用不再携带运行时版本。
    expect(flowEntry()?.flowVersionId).toBeNull();
  });
});

// #499 D08：保留期边界。缺 system 行回默认 60 天；非法存量值（负/浮点/字符串/null）与
// 既有坏形状档同构 fail-closed——跳过自动清理，绝不按默认 60 天误删用户归档。
describe("#499 D08 Archive 保留期边界", () => {
  it("缺 system 行时按默认 60 天清理超期归档", async () => {
    const row = await create("offers", OFFER);
    await call("DELETE", `/api/admin/offers/${row.id}`);
    DB.raw.prepare("UPDATE offers SET archived_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", row.id);

    const res = await call("POST", "/api/admin/archive/purge-expired");
    const body = (await res.json()) as any;
    expect(body.retentionDays).toBe(60);
    expect(body.purged).toBe(1);
    const list = (await (await call("GET", "/api/admin/archive?entity=offers")).json()) as any;
    expect(list.rows).toHaveLength(0);
  });

  for (const raw of [
    JSON.stringify({ archiveRetentionDays: -1 }),
    JSON.stringify({ archiveRetentionDays: 1.5 }),
    JSON.stringify({ archiveRetentionDays: "30" }),
    JSON.stringify({ archiveRetentionDays: null }),
  ]) {
    it(`存量值非法（${raw}）时跳过自动清理（fail-closed）`, async () => {
      const row = await create("offers", OFFER);
      await call("DELETE", `/api/admin/offers/${row.id}`);
      DB.raw.prepare("UPDATE offers SET archived_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", row.id);
      DB.raw.prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)").run(raw);

      const res = await call("GET", "/api/admin/archive?entity=offers");
      const body = (await res.json()) as any;
      expect(body.retentionDays).toBeNull();
      expect(body.purged).toBe(0);
      expect(body.rows).toHaveLength(1);
    });
  }

  it("#499 D08 runtime1 负控：部分非法页内合法保留天数被逐字段采纳并清理 48h 归档（不改语义）", async () => {
    const row = await create("offers", OFFER);
    await call("DELETE", `/api/admin/offers/${row.id}`);
    // 48 小时前归档（< 1 天保留期 cutoff），动态计算避免时钟偏移。
    DB.raw
      .prepare("UPDATE offers SET archived_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 2.1 * 86_400_000).toISOString(), row.id);
    DB.raw
      .prepare("INSERT INTO app_settings (key, value) VALUES ('system', ?)")
      .run(JSON.stringify({ archiveRetentionDays: 1, reportDisplay: "bogus" }));

    const res = await call("POST", "/api/admin/archive/purge-expired");
    const body = (await res.json()) as any;
    // runtime 用已保存的合法保留天数 1（与 GET /settings 显示默认 60 不一致，属负控取证）。
    expect(body.retentionDays).toBe(1);
    expect(body.purged).toBe(1);
    const list = (await (await call("GET", "/api/admin/archive?entity=offers")).json()) as any;
    expect(list.rows).toHaveLength(0);
  });

  it("GET /api/admin/archive/retention-preview 返回各表过期行数与保留天数且只读不删除", async () => {
    DB.raw
      .prepare(
        "INSERT INTO admin_logs (category, action, created_at) VALUES ('cron', 'test', '2020-01-01T00:00:00.000Z')",
      )
      .run();

    const unauth = await call("GET", "/api/admin/archive/retention-preview", undefined, false);
    expect(unauth.status).toBe(401);

    const res = await call("GET", "/api/admin/archive/retention-preview");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.dryRun).toBe(true);
    expect(body.totalExpired).toBe(1);
    expect(body.tables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "admin_logs", retentionDays: 30, expiredCount: 1 }),
        expect.objectContaining({ table: "conversion_click_context", retentionDays: 90, expiredCount: 0 }),
        expect.objectContaining({ table: "conversion_status_history", retentionDays: 180, expiredCount: 0 }),
        expect.objectContaining({ table: "click_stats_hourly", retentionDays: 365, expiredCount: 0 }),
      ]),
    );
    // 只读：admin_logs 中的过期记录未被删除
    const countRow = DB.raw.prepare("SELECT COUNT(*) AS n FROM admin_logs").get() as { n: number };
    expect(countRow.n).toBe(1);
  });
});
