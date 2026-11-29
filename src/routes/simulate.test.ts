// simulate.test.ts —— Admin Simulate traffic：用指定 IP/UA 走完整点击决策，dry-run 不产生副作用。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { buildSimulateUrl } from "./simulate";
import { saveFlowRuntimeVersion } from "../lib/runtime-versions";
import { resetIpReputationGenerationMemo } from "../lib/ip-reputation-lookup";
import { serializeBucket } from "../lib/ip-reputation-index";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "simulate-admin-secret-0123456789abcdef";
const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

interface SimBody {
  ok: boolean;
  result: {
    httpStatus: number;
    destination: string | null;
    flowId: string | null;
    isBot: boolean | null;
    unique: boolean | null;
    reputation: {
      ipClass: string;
      proxy: boolean;
      score: number;
      reasons?: string[];
      sources?: string[];
    } | null;
  };
}

let AUTH: { authorization: string };
let DB: Awaited<ReturnType<typeof createTestD1>>;
const openDbs: Awaited<ReturnType<typeof createTestD1>>[] = [];

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { authorization: `Bearer ${token}` };
});

beforeEach(async () => {
  resetIpReputationGenerationMemo();
  DB = await createTestD1();
  openDbs.push(DB);
  await DB.batch([
    DB.prepare("INSERT INTO campaigns(id,name,state) VALUES(1,'Sim','active')"),
    DB.prepare("INSERT INTO flows(id,campaign_id,name) VALUES(1,'1','Main')"),
    DB.prepare(
      "UPDATE flows SET state='active',is_default=0,position=0,weight=100,direct_url='https://matched.example/' WHERE id=1",
    ),
    DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('ip_reputation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).bind(
      JSON.stringify({
        enabled: true,
        proxyClasses: ["tor", "vpn", "hosting"],
        useTrustedLists: true,
        observeOnly: false,
      }),
    ),
  ]);
});

afterAll(() => {
  for (const db of openDbs) db.close();
});

function makeKv(values: Record<string, string> = {}) {
  const store = new Map(Object.entries(values));
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
}

function indexKv(gen = "t1") {
  return makeKv({
    "ipdb:idx:gen": gen,
    [`ipdb:idx:${gen}:meta`]: JSON.stringify({ version: 2, generation: gen, complete: true }),
    [`ipdb:idx:${gen}:v4:45`]: serializeBucket([
      { n: "45.142.26.2", b: 32, c: "vpn", r: "vpn:mullvad", s: "iplogs-mullvad-relays" },
    ]),
    [`ipdb:idx:${gen}:v4:3`]: serializeBucket([
      { n: "3.5.140.0", b: 22, c: "hosting", r: "dc:aws", s: "aws-ip-ranges" },
    ]),
  });
}

function env(opts: { ipDb?: ReturnType<typeof makeKv> | null; uniqueGet?: () => unknown } = {}) {
  const write = vi.fn();
  const uniqueGet = vi.fn(opts.uniqueGet ?? (() => ({ isUnique: async () => ({ isUnique: true }) })));
  // #530：计数型归因 DO 桩（CLICK_CONTEXT_DO），dry-run 不得触发任何 acquire/write。
  const attr = { idFromName: 0, get: 0, put: 0 };
  const attrDo = {
    idFromName: () => {
      attr.idFromName += 1;
      return "attr-id";
    },
    get: () => {
      attr.get += 1;
      return {
        putAttribution: async () => {
          attr.put += 1;
          return { status: "captured" };
        },
        getAttribution: async () => ({ status: "miss" }),
      };
    },
  };
  const out = {
    DB,
    ADMIN_JWT_SECRET: SECRET,
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "previous-simulate-secret",
    ENVIRONMENT: "preview",
    DOMAIN_CONFIG_CACHE: makeKv(),
    CLICK_AE: { writeDataPoint: write },
    UNIQUE_DO: { idFromName: vi.fn(() => "id"), get: uniqueGet },
    CLICK_CONTEXT_DO: attrDo,
    ...(opts.ipDb === null ? {} : { IP_DB_CACHE: opts.ipDb ?? indexKv() }),
  } as unknown as Env;
  return { env: out, write, uniqueGet, attr };
}

function simulate(body: unknown, e: Env = env().env) {
  return app.request(
    "/api/admin/simulate",
    {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    e,
  );
}

describe("POST /api/admin/simulate", () => {
  it("returns the routing decision and IP classification without side effects", async () => {
    const { env: e, write, uniqueGet } = env();
    const response = await simulate({ campaignId: "1", ip: "45.142.26.2", userAgent: ua }, e);
    expect(response.status).toBe(200);
    const body = (await response.json()) as SimBody;
    expect(body).toMatchObject({
      ok: true,
      result: {
        httpStatus: 302,
        flowId: "1",
        isBot: false,
        unique: null,
        reputation: {
          ipClass: "vpn",
          proxy: true,
          score: 80,
          reasons: ["vpn:mullvad"],
          sources: ["iplogs-mullvad-relays"],
        },
      },
    });
    expect(body.result.destination).toMatch(/^https:\/\/matched\.example\//);
    expect(write).not.toHaveBeenCalled();
    expect(uniqueGet).not.toHaveBeenCalled();
  });

  it("classifies cloud IPs as hosting", async () => {
    const body = (await (await simulate({ campaignId: "1", ip: "3.5.140.1", userAgent: ua })).json()) as SimBody;
    expect(body.result.reputation).toMatchObject({ ipClass: "hosting", proxy: true, score: 40 });
  });

  it("keeps unknown IPs clean", async () => {
    const body = (await (await simulate({ campaignId: "1", ip: "203.0.113.77", userAgent: ua })).json()) as SimBody;
    expect(body.result.reputation).toMatchObject({ ipClass: "clean", proxy: false, score: 0 });
  });

  it("marks unclassified when the index is unavailable but still returns a decision", async () => {
    const body = (await (
      await simulate({ campaignId: "1", ip: "45.142.26.2" }, env({ ipDb: null }).env)
    ).json()) as SimBody;
    expect(body.result.reputation?.ipClass).toBe("unclassified");
    expect(body.result.httpStatus).toBe(302);
    expect(env({ ipDb: null }).env).toBeTruthy();
  });

  it("returns 400 for an invalid IP or payload", async () => {
    expect((await simulate({ campaignId: "1", ip: "not-an-ip" })).status).toBe(400);
    expect((await simulate({ campaignId: "", ip: "45.142.26.2" })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", userAgent: "x".repeat(2000) })).status).toBe(400);
  });

  it("reports 404 for an inactive campaign without recording", async () => {
    await DB.prepare("UPDATE campaigns SET state='inactive' WHERE id=1").run();
    const { env: e, write } = env();
    const body = (await (await simulate({ campaignId: "1", ip: "45.142.26.2" }, e)).json()) as SimBody;
    expect(body.result.httpStatus).toBe(404);
    expect(write).not.toHaveBeenCalled();
  });

  it("applies Flow filters to the simulated click", async () => {
    const filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "ip_class", values: ["vpn"], mode: "IS", valueMode: "OR" }],
    });
    await DB.prepare("UPDATE flows SET filters=? WHERE id=1").bind(filters).run();
    expect(
      ((await (await simulate({ campaignId: "1", ip: "45.142.26.2", userAgent: ua })).json()) as SimBody).result
        .httpStatus,
    ).toBe(302);
    expect(
      ((await (await simulate({ campaignId: "1", ip: "3.5.140.1", userAgent: ua })).json()) as SimBody).result
        .httpStatus,
    ).toBe(404);
  });

  it("requires admin authentication", async () => {
    const response = await app.request(
      "/api/admin/simulate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "1", ip: "1.2.3.4" }),
      },
      env().env,
    );
    expect(response.status).toBe(401);
  });
});

describe("#530 模拟器 4 输入（Source/Keyword/Sub ID 1/Parameters）", () => {
  it("buildSimulateUrl 写入查询参数，显式单值字段覆盖同名 parameters", () => {
    const url = buildSimulateUrl("7", {
      source: "cnn.com",
      keyword: "summer sale",
      subId1: "s123",
      parameters: { utm_campaign: "x", cost: "1.5", keyword: "from-params" },
    });
    expect(url.searchParams.get("source")).toBe("cnn.com");
    expect(url.searchParams.get("keyword")).toBe("summer sale");
    expect(url.searchParams.get("sub_id_1")).toBe("s123");
    expect(url.searchParams.get("utm_campaign")).toBe("x");
    expect(url.searchParams.get("cost")).toBe("1.5");
  });

  it("keyword 落入标准 Flow filter 判定（匹配 302 / 不匹配 404，仍 dry-run）", async () => {
    await DB.prepare("UPDATE flows SET filters=? WHERE id=1")
      .bind(JSON.stringify({ version: 2, rows: [{ type: "keyword", values: ["shoes"], mode: "IS" }] }))
      .run();
    const hit = (await (await simulate({ campaignId: "1", ip: "45.142.26.2", keyword: "shoes" })).json()) as SimBody;
    expect(hit.result.httpStatus).toBe(302);
    const miss = (await (await simulate({ campaignId: "1", ip: "45.142.26.2", keyword: "hats" })).json()) as SimBody;
    expect(miss.result.httpStatus).toBe(404);
  });

  it("source/subId1/parameters 单值不破坏 dry-run 决策", async () => {
    const { env: e, write } = env();
    const body = (await (
      await simulate(
        {
          campaignId: "1",
          ip: "45.142.26.2",
          source: "cnn.com",
          subId1: "s1",
          parameters: { utm_campaign: "x", cost: "1.5" },
        },
        e,
      )
    ).json()) as SimBody;
    expect(body.result.httpStatus).toBe(302);
    expect(body.result.flowId).toBe("1");
    expect(write).not.toHaveBeenCalled();
  });

  it("拒绝越界单值（参数数量/键名/值长度/显式字段长度）", async () => {
    const params101 = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, "v"]));
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", parameters: params101 })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", parameters: { "a b": "v" } })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", parameters: { "": "v" } })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", parameters: { k: "x".repeat(2049) } })).status).toBe(
      400,
    );
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", parameters: [] })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", source: "s".repeat(129) })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", keyword: "k".repeat(513) })).status).toBe(400);
    expect((await simulate({ campaignId: "1", ip: "45.142.26.2", subId1: "s".repeat(129) })).status).toBe(400);
  });

  it("#530 dry-run Direct 分支：归因 DO get/put 0，AE/stats/caps 0", async () => {
    const { env: e, write, uniqueGet, attr } = env();
    const body = (await (await simulate({ campaignId: "1", ip: "45.142.26.2", userAgent: ua }, e)).json()) as SimBody;
    expect(body.result.httpStatus).toBe(302);
    expect(write).not.toHaveBeenCalled();
    expect(uniqueGet).not.toHaveBeenCalled();
    expect(attr).toEqual({ idFromName: 0, get: 0, put: 0 });
  });

  it("#530 dry-run Offer 分支（published v1）：归因 DO get/put 0，AE 0", async () => {
    const schemaRevision = "dryrun-offer-v1";
    await DB.batch([
      DB.prepare("INSERT INTO offers(id,name,url) VALUES(1,'O','https://offer.example/')"),
      DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES('1','1',100,0)"),
      DB.prepare(
        "UPDATE flows SET direct_url=NULL, landing_offer_mode='independent', schema_revision=? WHERE id=1",
      ).bind(schemaRevision),
      DB.prepare(
        "INSERT INTO app_settings(key,value) VALUES('privacy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).bind(JSON.stringify({ allowCollectingData: true })),
    ]);
    // 发布真实 v1 版本，不绕过 published runtime（此前未发布夹具返回 503 属夹具错误，不放宽断言）。
    await saveFlowRuntimeVersion(DB, {
      v: 1,
      campaignId: "1",
      flowId: "1",
      schemaRevision,
      offerSelection: "before_click",
      landingPool: [],
      offerPool: [{ offerId: "1", weight: 100, position: 0 }],
    });
    const { env: e, write, attr } = env();
    const res = await simulate({ campaignId: "1", ip: "45.142.26.2", userAgent: ua }, e);
    expect(res.status).toBe(200);
    const body = (await res.json()) as SimBody & { result: { offerId?: string | null } };
    expect(body.ok).toBe(true);
    expect(body.result.httpStatus).toBe(302);
    expect(body.result.offerId).toBe("1");
    expect(write).not.toHaveBeenCalled();
    expect(attr).toEqual({ idFromName: 0, get: 0, put: 0 });
  });
});
