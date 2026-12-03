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
  isIpDbLocked,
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
  body: BodyInit | null = null,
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

function onlyEnabledOverrides(...ids: string[]): Record<string, { enabled: boolean; cadence: IpDbCadence }> {
  const out: Record<string, { enabled: boolean; cadence: IpDbCadence }> = {};
  for (const s of IP_DB_SOURCES) out[s.id] = { enabled: false, cadence: s.defaultCadence };
  for (const id of ids) {
    const s = catalog(id);
    out[id] = { enabled: true, cadence: s.defaultCadence };
  }
  return out;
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

  function dueConfig(): IpDbSettings {
    return normalizeIpDbSettings({ autoUpdate: true, updateHourUtc: 3, updateMinuteUtc: 37 });
  }

  it("autoUpdate:false at 03:37 → false", () => {
    const c = normalizeIpDbSettings({ autoUpdate: false, updateHourUtc: 3, updateMinuteUtc: 37 });
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c)).toBe(false);
  });

  it("autoUpdate:true at 03:36 → false; at 03:37 → true", () => {
    const c = dueConfig();
    expect(isIpDbRunDue(at("2026-11-25T03:36:59Z"), c)).toBe(false);
    expect(isIpDbRunDue(at("2026-11-25T03:37:00Z"), c)).toBe(true);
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
  it("mullvad-active → only active rows", () => {
    const body =
      "hostname,country_code,country,city,ipv4,ipv6,provider,type,active,owned\n" +
      "a,al,Albania,Tirana,1.1.1.1,,p,wireguard,1,0\n" +
      "b,al,Albania,Tirana,2.2.2.2,,p,openvpn,0,0\n" +
      "c,al,Albania,Tirana,3.3.3.3,,p,wireguard,1,1\n";
    expect(countRecords(body, catalog("iplogs-mullvad-relays"))).toBe(2);
  });
  it("json:providers → 2", () => {
    expect(countRecords('{"providers":[{},{}]}', catalog("iplogs-vpn-providers"))).toBe(2);
  });
  it("new sources keep the intended defaults", () => {
    expect(catalog("iplogs-mullvad-relays")).toMatchObject({ defaultEnabled: true, countMode: "mullvad-active" });
    expect(catalog("iplogs-tor-relays")).toMatchObject({ defaultEnabled: false, kind: "context" });
    expect(catalog("iplogs-vpn-providers")).toMatchObject({ defaultEnabled: false, countMode: "json:providers" });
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

  it("Content-Length over maxBytes fails before reading body", async () => {
    const { env, kv } = await makeEnv();
    // 声明 200000 > 128KB 上限；实际 body 仅 3 字节（若真读体则会成功，故 error 断言已证走 Content-Length 预检）。
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          mockResponse(stream, { headers: { "content-length": "200000" }, url: "https://www.cloudflare.com/ips-v4" }),
        ),
    );
    const results = await updateIpDbSources(env, ["cloudflare-ips-v4"]);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toContain("maxBytes");
    expect(results[0].error).toContain("200000");
    expect(kv.__store.has("ipdb:raw:cloudflare-ips-v4")).toBe(false);
  });

  it("streamed body over maxBytes fails without writing KV", async () => {
    const { env, db, kv } = await makeEnv();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(100_000));
        controller.enqueue(new Uint8Array(100_000));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockResponse(stream, { url: "https://www.cloudflare.com/ips-v4" })),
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

  it.each(["AbortError", "TimeoutError"])("%s fails as timeout", async (name) => {
    const { env } = await makeEnv();
    const err = new Error("The operation was aborted");
    err.name = name;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(err));
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"]);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toBe("timeout");
  });

  it("lock present throws IpDbLockedError and does not fetch", async () => {
    const nowMs = Date.parse("2026-11-25T03:37:00Z");
    const { env, db } = await makeEnv();
    await db
      .prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', ?)")
      .bind(JSON.stringify({ runId: "run-123", expiresAt: nowMs + 60_000 }))
      .run();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(updateIpDbSources(env, ["iplogs-datacenter-asns"], { nowMs })).rejects.toBeInstanceOf(IpDbLockedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("expired or invalid D1 lock can be acquired and is released on completion", async () => {
    const nowMs = Date.parse("2026-11-25T03:37:00Z");
    const { env, db } = await makeEnv();
    await db
      .prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', ?)")
      .bind(JSON.stringify({ runId: "old-run", expiresAt: nowMs }))
      .run();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(mockResponse("asn,name\n1,a\n", { url: "https://iplogs.com/data/datacenter-asns.csv" })),
        ),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns"], { nowMs });
    expect(results[0].status).toBe("ok");
    expect(await isIpDbLocked(db, nowMs)).toBe(false);

    // Invalid JSON lock row is also overwritten
    await db.prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', 'not-json')").run();
    const results2 = await updateIpDbSources(env, ["iplogs-datacenter-asns"], { nowMs });
    expect(results2[0].status).toBe("ok");
    expect(await isIpDbLocked(db, nowMs)).toBe(false);
  });

  it("concurrent updateIpDbSources allows only 1 runner and rejects second with IpDbLockedError", async () => {
    const nowMs = Date.parse("2026-11-25T03:37:00Z");
    const { env, db } = await makeEnv();
    let releaseFetch!: (res: Response) => void;
    const fetchStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(() => {
          resolve();
          return new Promise<Response>((res) => {
            releaseFetch = res;
          });
        }),
      );
    });

    const firstRun = updateIpDbSources(env, ["iplogs-datacenter-asns"], { nowMs });
    await fetchStarted;
    expect(await isIpDbLocked(db, nowMs)).toBe(true);

    await expect(updateIpDbSources(env, ["iplogs-datacenter-asns"], { nowMs })).rejects.toBeInstanceOf(IpDbLockedError);
    expect(fetch).toHaveBeenCalledTimes(1);

    releaseFetch(mockResponse("asn,name\n1,a\n", { url: "https://iplogs.com/data/datacenter-asns.csv" }));
    const results = await firstRun;
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("ok");
    expect(await isIpDbLocked(db, nowMs)).toBe(false);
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

  it("run byte budget exhausted → remaining sources skipped with error", async () => {
    const { env } = await makeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => Promise.resolve(mockResponse("abc", { url }))),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns", "iplogs-tor-exits", "cloudflare-ips-v4"], {
      maxRunBytes: 5,
    });
    expect(results.map((r) => r.status)).toEqual(["ok", "ok", "skipped"]);
    expect(results[2].error).toBe("run budget exceeded");
  });

  it("run wall-clock budget exhausted → remaining skipped", async () => {
    const { env } = await makeEnv();
    let clock = 1_000_000;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        clock += 2_000;
        return Promise.resolve(mockResponse("abc", { url }));
      }),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns", "iplogs-tor-exits", "cloudflare-ips-v4"], {
      now: () => clock,
      maxRunMs: 1_000,
      maxRunBytes: Number.POSITIVE_INFINITY,
    });
    expect(results.map((r) => r.status)).toEqual(["ok", "skipped", "skipped"]);
    expect(results[1].error).toBe("run budget exceeded");
  });

  it("KV put failure yields per-source error and continues", async () => {
    const { env, db } = await makeEnv();
    const kv = (env as unknown as { IP_DB_CACHE: FakeKv }).IP_DB_CACHE;
    const put = kv.put.bind(kv);
    let failNextRaw = true;
    kv.put = (async (key: string, value: string) => {
      if (key.startsWith("ipdb:raw:") && failNextRaw) {
        failNextRaw = false;
        throw new Error("kv boom");
      }
      return put(key, value);
    }) as unknown as FakeKv["put"];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => Promise.resolve(mockResponse("abc", { url }))),
    );
    const results = await updateIpDbSources(env, ["iplogs-datacenter-asns", "iplogs-tor-exits"]);
    expect(results).toHaveLength(2);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toContain("kv put");
    expect(results[1].status).toBe("ok");
    expect((await readIpDbStates(db)).get("iplogs-datacenter-asns")!.status).toBe("error");
    expect((await readIpDbStates(db)).get("iplogs-tor-exits")!.status).toBe("ok");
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

  it("manual update of one source does not block another due source", async () => {
    const { env, db } = await makeEnv({ config: { autoUpdate: true, updateHourUtc: 0, updateMinuteUtc: 0 } });
    await writeIpDbState(db, {
      ...baseState,
      sourceId: "iplogs-tor-exits",
      status: "ok",
      lastAttemptAt: "2026-11-25T03:37:00Z",
      lastSuccessAt: "2026-11-25T03:37:00Z",
    });
    const fetchMock = vi.fn().mockImplementation((url: string) => Promise.resolve(mockResponse("", { url })));
    vi.stubGlobal("fetch", fetchMock);
    const results = await runIpDbUpdatesDue(env, Date.parse("2026-11-25T03:37:00Z"));
    expect(results).not.toBeNull();
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).not.toContain("https://iplogs.com/data/tor-exits.csv");
    expect(urls).toContain("https://iplogs.com/data/datacenter-asns.csv");
  });

  it("weekly source not eligible at 2 days, eligible at 8 days", async () => {
    const config = {
      autoUpdate: true,
      updateHourUtc: 0,
      updateMinuteUtc: 0,
      sources: onlyEnabledOverrides("iplogs-vpn-asns"),
    };
    const { env, db } = await makeEnv({ config });
    const fetchMock = vi.fn().mockImplementation((url: string) => Promise.resolve(mockResponse("", { url })));
    vi.stubGlobal("fetch", fetchMock);
    const nowMs = Date.parse("2026-11-25T03:37:00Z");

    await writeIpDbState(db, {
      ...baseState,
      sourceId: "iplogs-vpn-asns",
      status: "ok",
      lastAttemptAt: null,
      lastSuccessAt: "2026-11-23T03:37:00Z",
    });
    expect(await runIpDbUpdatesDue(env, nowMs)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await writeIpDbState(db, {
      ...baseState,
      sourceId: "iplogs-vpn-asns",
      status: "ok",
      lastAttemptAt: null,
      lastSuccessAt: "2026-11-17T03:37:00Z",
    });
    const results = await runIpDbUpdatesDue(env, nowMs);
    expect(results).not.toBeNull();
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain("https://iplogs.com/data/vpn-asns.csv");
  });

  it("returns null when not due", async () => {
    const { env } = await makeEnv({ config: { autoUpdate: false } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await runIpDbUpdatesDue(env, Date.parse("2026-11-25T03:37:00Z"))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("isIpDbLocked", () => {
  it("reflects absence, active, expired, and malformed lock rows", async () => {
    const db = await freshDb();
    const nowMs = Date.parse("2026-11-25T03:37:00Z");
    expect(await isIpDbLocked(db, nowMs)).toBe(false);

    await db
      .prepare("INSERT INTO app_meta (key, value) VALUES ('ipdb:lock', ?)")
      .bind(JSON.stringify({ runId: "r1", expiresAt: nowMs + 1 }))
      .run();
    expect(await isIpDbLocked(db, nowMs)).toBe(true);

    await db
      .prepare("UPDATE app_meta SET value = ? WHERE key = 'ipdb:lock'")
      .bind(JSON.stringify({ runId: "r1", expiresAt: nowMs }))
      .run();
    expect(await isIpDbLocked(db, nowMs)).toBe(false);

    await db.prepare("UPDATE app_meta SET value = 'bad-json' WHERE key = 'ipdb:lock'").run();
    expect(await isIpDbLocked(db, nowMs)).toBe(false);
  });
});
