// ip-dbs.test.ts —— Geo & IP DBs 更新引擎（TDD）：配置加载、到期判断、记录计数、抓取/KV/状态/锁。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KVNamespace } from "@cloudflare/workers-types";
import type { Env } from "../types";

import { createTestD1 } from "./testing/sqlite-d1";
import {
  IP_DB_SOURCES,
  normalizeIpDbSettings,
  type IpDbCadence,
  type IpDbSettings,
  type IpDbSource,
} from "../../shared/ip-db-sources";
import { type IpDbState, readIpDbStates, writeIpDbState } from "./ip-db-state";
import {
  IpDbLockedError,
  countRecords,
  isIpDbRunDue,
  loadIpDbConfig,
  runIpDbUpdatesDue,
  updateIpDbSources,
} from "./ip-dbs";

type TestD1 = Awaited<ReturnType<typeof createTestD1>>;
const openDbs: TestD1[] = [];

afterEach(() => {
  for (const db of openDbs) db.close();
  openDbs.length = 0;
  vi.unstubAllGlobals();
});

function makeKv(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    __store: store,
    __puts: [] as string[],
  } as unknown as KVNamespace & { __store: Map<string, string>; __puts: string[] };
}
type FakeKv = ReturnType<typeof makeKv>;

async function freshDb(): Promise<TestD1> {
  const db = await createTestD1();
  openDbs.push(db);
  return db;
}

async function makeEnv(opts: { config?: unknown; kvSeed?: Record<string, string> } = {}): Promise<{
  env: Env;
  db: TestD1;
  kv: FakeKv;
}> {
  const db = await freshDb();
  if (opts.config !== undefined) {
    await db
      .prepare("INSERT INTO app_settings (key, value) VALUES ('ip_dbs', ?)")
      .bind(JSON.stringify(opts.config))
      .run();
  }
  const kv = makeKv(opts.kvSeed);
  // 记录 raw key 的写入次数（锁的写入不计入）。
  const put = kv.put;
  kv.put = (async (key: string, value: string) => {
    if (key.startsWith("ipdb:raw:")) kv.__puts.push(key);
    return put(key, value);
  }) as unknown as FakeKv["put"];
  return { env: { DB: db, IP_DB_CACHE: kv } as unknown as Env, db, kv };
}

function mockResponse(
  body: string | null = null,
  init: { status?: number; headers?: Record<string, string>; url?: string } = {},
): Response {
  const res = new Response(body, { status: init.status, headers: init.headers });
  Object.defineProperty(res, "url", { value: init.url ?? "", writable: false });
  return res;
}

function catalog(id: string): IpDbSource {
  const src = IP_DB_SOURCES.find((s) => s.id === id);
  if (!src) throw new Error(`unknown catalog id ${id}`);
  return src;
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

describe("isIpDbRunDue", () => {
  const at = (iso: string) => Date.parse(iso);

  function dueConfig(overrides: Partial<IpDbSettings> = {}): IpDbSettings {
    return normalizeIpDbSettings({ autoUpdate: true, updateHourUtc: 3, updateMinuteUtc: 37, ...overrides });
  }

  function onlyEnabled(...ids: string[]) {
    const sources: Record<string, { enabled: boolean; cadence: IpDbCadence }> = {};
    for (const s of IP_DB_SOURCES) sources[s.id] = { enabled: false, cadence: s.defaultCadence };
    for (const id of ids) {
      const s = catalog(id);
      sources[id] = { enabled: true, cadence: s.defaultCadence };
    }
    return { sources };
  }

  it("autoUpdate:false at 03:37 → false", () => {
    const c = normalizeIpDbSettings({ autoUpdate: false, updateHourUtc: 3, updateMinuteUtc: 37 });
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c, new Map())).toBe(false);
  });

  it("autoUpdate:true at 03:36 → false; at 03:37 with no state → true", () => {
    const c = dueConfig();
    expect(isIpDbRunDue(at("2026-11-25T03:36:59Z"), c, new Map())).toBe(false);
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c, new Map())).toBe(true);
  });

  it("same-day last_attempt_at → false; next day 03:37 → true", () => {
    const c = dueConfig();
    const map = new Map([
      [
        "iplogs-datacenter-asns",
        { ...baseState, sourceId: "iplogs-datacenter-asns", lastAttemptAt: "2026-11-25T02:00:00Z" },
      ],
    ]);
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c, map)).toBe(false);
    expect(isIpDbRunDue(at("2026-11-26T03:37:00Z"), c, map)).toBe(true);
  });

  it("weekly source last_success 2 days ago → not due; 8 days ago → due", () => {
    const c = dueConfig(onlyEnabled("iplogs-vpn-asns"));
    const twoDays = new Map([
      ["iplogs-vpn-asns", { ...baseState, sourceId: "iplogs-vpn-asns", lastSuccessAt: "2026-11-23T03:37:00Z" }],
    ]);
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c, twoDays)).toBe(false);
    const eightDays = new Map([
      ["iplogs-vpn-asns", { ...baseState, sourceId: "iplogs-vpn-asns", lastSuccessAt: "2026-11-17T03:37:00Z" }],
    ]);
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c, eightDays)).toBe(true);
  });
});

describe("countRecords", () => {
  it("lines with header → 2", () => {
    expect(countRecords("asn,name\n1,a\n2,b\n", catalog("iplogs-datacenter-asns"))).toBe(2);
  });
  it("lines with commentPrefix → 2", () => {
    expect(countRecords("# c\n1\n2\n", catalog("iplogs-firehol-abusers"))).toBe(2);
  });
  it("json:prefixes → 2", () => {
    expect(countRecords('{"prefixes":[{},{}]}', catalog("aws-ip-ranges"))).toBe(2);
  });
  it("json:addresses → 1", () => {
    expect(countRecords('{"addresses":["a"]}', catalog("fastly-ranges"))).toBe(1);
  });
  it("json:oracle-cidrs → 3", () => {
    expect(countRecords('{"regions":[{"cidrs":["a","b"]},{"cidrs":["c"]}]}', catalog("oracle-cloud-ranges"))).toBe(3);
  });
  it("malformed JSON → null", () => {
    expect(countRecords("not json", catalog("aws-ip-ranges"))).toBeNull();
  });
});

describe("loadIpDbConfig", () => {
  it("returns defaults when row missing", async () => {
    const { db } = await makeEnv();
    const cfg = await loadIpDbConfig(db);
    expect(cfg.autoUpdate).toBe(false);
    expect(cfg.updateHourUtc).toBe(3);
    expect(cfg.updateMinuteUtc).toBe(37);
    expect(cfg.sources["aws-ip-ranges"]).toEqual({ enabled: true, cadence: "daily" });
  });
  it("parses stored JSON and normalizes overrides", async () => {
    const { db } = await makeEnv({
      config: { autoUpdate: true, sources: { "iplogs-tor-exits": { enabled: false, cadence: "monthly" } } },
    });
    const cfg = await loadIpDbConfig(db);
    expect(cfg.autoUpdate).toBe(true);
    expect(cfg.sources["iplogs-tor-exits"]).toEqual({ enabled: false, cadence: "monthly" });
    expect(cfg.sources["aws-ip-ranges"]).toEqual({ enabled: true, cadence: "daily" });
  });
  it("falls back to defaults on malformed JSON", async () => {
    const db = await freshDb();
    await db.prepare("INSERT INTO app_settings (key, value) VALUES ('ip_dbs', 'not json')").run();
    const cfg = await loadIpDbConfig(db);
    expect(cfg.autoUpdate).toBe(false);
  });
});

describe("updateIpDbSources", () => {
  it("200 text stores raw KV, counts records and sha256", async () => {
    const { env, db, kv } = await makeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockResponse("asn,name\n1,a\n2,b\n", {
          headers: { etag: '"abc"', "last-modified": "Wed, 25 Nov 2026 03:00:00 GMT" },
          url: "https://iplogs.com/data/datacenter-asns.csv",
        }),
      ),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"]);
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("ok");
    expect(results[0].records).toBe(2);
    expect(results[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(kv.__store.get("ipdb:raw:iplogs-datacenter-asns")).toBe("asn,name\n1,a\n2,b\n");
    const state = (await readIpDbStates(db)).get("iplogs-datacenter-asns")!;
    expect(state.status).toBe("ok");
    expect(state.records).toBe(2);
    expect(state.etag).toBe('"abc"');
    expect(state.httpStatus).toBe(200);
  });

  it("304 keeps raw KV and preserves records/sha256", async () => {
    const prev: IpDbState = {
      ...baseState,
      sourceId: "iplogs-datacenter-asns",
      status: "ok",
      lastAttemptAt: "2026-11-24T03:37:00Z",
      lastSuccessAt: "2026-11-24T03:37:00Z",
      etag: '"old"',
      lastModified: "Wed, 24 Nov 2026 03:00:00 GMT",
      bytes: 100,
      records: 42,
      sha256: "ab".repeat(32),
      httpStatus: 200,
    };
    const { env, db, kv } = await makeEnv({ kvSeed: { "ipdb:raw:iplogs-datacenter-asns": "OLD-BODY" } });
    await writeIpDbState(db, prev);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(mockResponse(null, { status: 304, url: "https://iplogs.com/data/datacenter-asns.csv" })),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"]);
    expect(results[0]).toMatchObject({ status: "ok", httpStatus: 304, records: 42, sha256: "ab".repeat(32) });
    expect(kv.__store.get("ipdb:raw:iplogs-datacenter-asns")).toBe("OLD-BODY");
    expect(kv.__puts).toEqual([]);
    const state = (await readIpDbStates(db)).get("iplogs-datacenter-asns")!;
    expect(state.status).toBe("ok");
    expect(state.records).toBe(42);
    expect(state.sha256).toBe("ab".repeat(32));
    expect(state.httpStatus).toBe(304);
  });

  it("oversize maxBytes fails without writing KV", async () => {
    const { env, db, kv } = await makeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockResponse("x".repeat(200_000), { url: "https://www.cloudflare.com/ips-v4" })),
    );
    const results = await updateIpDbSources(env, ["cloudflare-ips-v4"]);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toContain("maxBytes");
    expect(kv.__store.has("ipdb:raw:cloudflare-ips-v4")).toBe(false);
    expect((await readIpDbStates(db)).get("cloudflare-ips-v4")!.status).toBe("error");
  });

  it("non-2xx fails without writing KV", async () => {
    const { env, db, kv } = await makeEnv();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(mockResponse("gone", { status: 404, url: "https://iplogs.com/data/datacenter-asns.csv" })),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"]);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toBe("HTTP 404");
    expect(kv.__store.has("ipdb:raw:iplogs-datacenter-asns")).toBe(false);
    expect((await readIpDbStates(db)).get("iplogs-datacenter-asns")!.status).toBe("error");
  });

  it("redirect to unlisted host fails without writing KV", async () => {
    const { env, kv } = await makeEnv();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockResponse("x", { url: "https://evil.example.com/data.csv" })));
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"]);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toContain("host");
    expect(kv.__store.has("ipdb:raw:iplogs-datacenter-asns")).toBe(false);
  });

  it("timeout (AbortError) fails", async () => {
    const { env } = await makeEnv();
    const abort = new Error("The operation was aborted");
    abort.name = "AbortError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"]);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toBe("timeout");
  });

  it("lock present throws IpDbLockedError and does not fetch", async () => {
    const { env } = await makeEnv({ kvSeed: { "ipdb:lock": "run-123" } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(updateIpDbSources(env, ["iplogs-datacenter-asns"])).rejects.toBeInstanceOf(IpDbLockedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("count failure stores raw but sets records null and error count:", async () => {
    const { env, db, kv } = await makeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockResponse("not json", { url: "https://ip-ranges.amazonaws.com/ip-ranges.json" })),
    );
    const results = await updateIpDbSources(env, ["aws-ip-ranges"]);
    expect(results[0].status).toBe("ok");
    expect(results[0].records).toBeNull();
    expect(results[0].error).toMatch(/^count:/);
    expect(kv.__store.get("ipdb:raw:aws-ip-ranges")).toBe("not json");
    const state = (await readIpDbStates(db)).get("aws-ip-ranges")!;
    expect(state.status).toBe("ok");
    expect(state.error).toMatch(/^count:/);
  });

  it("unknown id → skipped", async () => {
    const { env } = await makeEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const results = await updateIpDbSources(env, ["nope"]);
    expect(results).toEqual([
      {
        id: "nope",
        status: "skipped",
        httpStatus: null,
        bytes: null,
        records: null,
        sha256: null,
        error: "unknown source",
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("empty ids returns []", async () => {
    const { env } = await makeEnv();
    await expect(updateIpDbSources(env, [])).resolves.toEqual([]);
  });
});

describe("runIpDbUpdatesDue", () => {
  it("does not fetch a disabled source", async () => {
    const { env } = await makeEnv({
      config: {
        autoUpdate: true,
        updateHourUtc: 0,
        updateMinuteUtc: 0,
        sources: { "aws-ip-ranges": { enabled: false, cadence: "daily" } },
      },
    });
    const fetchMock = vi.fn().mockImplementation((url: string) => Promise.resolve(mockResponse("", { url })));
    vi.stubGlobal("fetch", fetchMock);
    const results = await runIpDbUpdatesDue(env, Date.parse("2026-11-25T03:37:00Z"));
    expect(results).not.toBeNull();
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).not.toContain("https://ip-ranges.amazonaws.com/ip-ranges.json");
  });

  it("returns null when not due", async () => {
    const { env } = await makeEnv({ config: { autoUpdate: false } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await runIpDbUpdatesDue(env, Date.parse("2026-11-25T03:37:00Z"))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
