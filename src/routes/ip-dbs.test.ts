// ip-dbs.test.ts —— Admin API（Task 5）：GET 状态合并 + POST 手动更新。
// 守卫在 app 级（/api/admin/* requireAdmin），本测试不重复鉴权；只测路由语义。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KVNamespace } from "@cloudflare/workers-types";
import type { Env } from "../types";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { writeIpDbState, type IpDbState } from "../lib/ip-db-state";
import { IP_DB_SOURCES } from "../../shared/ip-db-sources";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { authorization: string };
let DB: Awaited<ReturnType<typeof createTestD1>>;
const openDbs: Awaited<ReturnType<typeof createTestD1>>[] = [];

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { authorization: `Bearer ${token}` };
});

beforeEach(async () => {
  DB = await createTestD1();
  openDbs.push(DB);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  for (const db of openDbs) db.close();
});

function makeKv(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const kv = {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    __store: store,
  };
  return kv as unknown as KVNamespace & { __store: Map<string, string> };
}

function env(opts: { kv?: KVNamespace; withKv?: boolean } = {}) {
  const out: Record<string, unknown> = { DB, ADMIN_JWT_SECRET: SECRET };
  if (opts.withKv !== false) out.IP_DB_CACHE = opts.kv ?? makeKv();
  return out as unknown as Env;
}

function mockResponse(body: BodyInit | null = null, url = ""): Response {
  const res = new Response(body);
  Object.defineProperty(res, "url", { value: url, writable: false });
  return res;
}

/** 存储配置仅启用指定 source，其余全部关闭（模拟 loadIpDbConfig 读取归一化结果）。 */
async function storeConfigOnly(id: string) {
  const sources: Record<string, { enabled: boolean; cadence: string }> = {};
  for (const s of IP_DB_SOURCES) sources[s.id] = { enabled: false, cadence: s.defaultCadence };
  sources[id] = { enabled: true, cadence: IP_DB_SOURCES.find((s) => s.id === id)!.defaultCadence };
  await DB.prepare("INSERT INTO app_settings (key, value) VALUES ('ip_dbs', ?)")
    .bind(JSON.stringify({ sources }))
    .run();
}

function get(headers: Record<string, string> = AUTH, e = env()) {
  return app.request("/api/admin/ip-dbs", { headers }, e);
}

function post(body: unknown, e = env(), headers: Record<string, string> = AUTH) {
  return app.request(
    "/api/admin/ip-dbs/update",
    { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) },
    e,
  );
}

const baseState: IpDbState = {
  sourceId: "",
  status: "never",
  lastAttemptAt: null,
  lastSuccessAt: null,
  etag: null,
  lastModified: null,
  bytes: null,
  records: null,
  sha256: null,
  httpStatus: null,
  error: null,
};

describe("GET /api/admin/ip-dbs", () => {
  it("200：catalog 全量 + 配置默认值 + 缺行 state=never", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = (await res.json()) as any;
    expect(json.ok).toBe(true);
    expect(json.sources).toHaveLength(IP_DB_SOURCES.length);
    expect(json.config.autoUpdate).toBe(false);
    expect(json.config.updateHourUtc).toBe(3);
    expect(json.config.updateMinuteUtc).toBe(37);
    const tor = json.sources.find((s: { id: string }) => s.id === "iplogs-tor-exits");
    expect(tor.enabled).toBe(true);
    expect(tor.cadence).toBe("daily");
    expect(tor.state.status).toBe("never");
    expect(tor.state.lastAttemptAt).toBeNull();
    expect(tor.state.records).toBeNull();
  });

  it("合并已存 state 行", async () => {
    await writeIpDbState(DB, {
      ...baseState,
      sourceId: "iplogs-tor-exits",
      status: "ok",
      lastAttemptAt: "2026-11-25T03:37:00.000Z",
      lastSuccessAt: "2026-11-25T03:37:00.000Z",
      etag: '"abc"',
      bytes: 123,
      records: 45,
      sha256: "ab".repeat(32),
      httpStatus: 200,
    });
    const json = (await (await get()).json()) as any;
    const tor = json.sources.find((s: { id: string }) => s.id === "iplogs-tor-exits");
    expect(tor.state.status).toBe("ok");
    expect(tor.state.records).toBe(45);
    expect(tor.state.etag).toBe('"abc"');
    expect(tor.state.httpStatus).toBe(200);
  });

  it("无 token → 401（app 级守卫）", async () => {
    const res = await get({});
    expect(res.status).toBe(401);
  });
});

describe("POST /api/admin/ip-dbs/update", () => {
  it("200：显式 ids 手动更新返回结果", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockResponse("1.2.3.4\n", "https://iplogs.com/data/tor-exits.csv")),
    );
    const res = await post({ ids: ["iplogs-tor-exits"] });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = (await res.json()) as any;
    expect(json.ok).toBe(true);
    expect(json.results).toHaveLength(1);
    expect(json.results[0]).toMatchObject({ id: "iplogs-tor-exits", status: "ok" });
  });

  it("缺 ids → 使用 config 里启用的 source", async () => {
    await storeConfigOnly("iplogs-tor-exits");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => Promise.resolve(mockResponse("1.2.3.4\n", url))),
    );
    const res = await post({});
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.results).toHaveLength(1);
    expect(json.results[0].id).toBe("iplogs-tor-exits");
    expect(json.results[0].status).toBe("ok");
  });

  it("未知 id → 400", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await post({ ids: ["nope"] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ids 超过目录长度 → 400", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await post({ ids: Array(IP_DB_SOURCES.length + 1).fill("iplogs-tor-exits") });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("正在运行（D1 锁存在）→ 409", async () => {
    await DB.prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', ?)")
      .bind(JSON.stringify({ runId: "run-123", expiresAt: Date.now() + 60_000 }))
      .run();
    const res = await post({ ids: ["iplogs-tor-exits"] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, status: 409, error: "update already running" });
  });

  it("非锁异常 → 502", async () => {
    const brokenEnv = {
      ...env(),
      DB: {
        prepare: () => {
          throw new Error("db boom");
        },
      },
    } as unknown as Env;
    const res = await post({ ids: ["iplogs-tor-exits"] }, brokenEnv);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, status: 502 });
  });

  it("无 IP_DB_CACHE → 503", async () => {
    const res = await post({ ids: ["iplogs-tor-exits"] }, env({ withKv: false }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, status: 503 });
  });
});

describe("POST /api/admin/ip-dbs/index/rebuild", () => {
  it("正在运行（D1 锁存在）→ 409", async () => {
    await DB.prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', ?)")
      .bind(JSON.stringify({ runId: "run-123", expiresAt: Date.now() + 60_000 }))
      .run();
    const res = await app.request("/api/admin/ip-dbs/index/rebuild", { method: "POST", headers: AUTH }, env());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, status: 409, error: "update already running" });
  });

  it("D1 锁已过期时允许继续重建索引", async () => {
    await storeConfigOnly("iplogs-tor-exits");
    await DB.prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', ?)")
      .bind(JSON.stringify({ runId: "run-old", expiresAt: Date.now() - 1000 }))
      .run();
    const res = await app.request(
      "/api/admin/ip-dbs/index/rebuild",
      { method: "POST", headers: AUTH },
      env({ kv: makeKv({ "ipdb:raw:iplogs-tor-exits": "ip\n1.2.3.4\n" }) }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });
});
