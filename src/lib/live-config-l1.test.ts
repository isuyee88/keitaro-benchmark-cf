// live-config-l1.test.ts —— #perf-P0-A：点击热路径 colo-local L1 快照。
// 覆盖：稳定 URL、形状校验、重验节流、冷 isolate 快照命中（0 KV / 0 D1）、开关回退、
//     无 defer 不走快照、选择器变化后重验删除快照、回源后回填快照。
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Env } from "../types";
import {
  readLiveClickConfigCached,
  readLiveConfigVersion,
  readCampaignEpoch,
  resetLiveConfigCacheMemos,
  globalRulesApiUrl,
  globalRulesCacheKey,
  isCampaignDecisionBlockV3,
  liveConfigCacheKey,
  liveConfigLatestKey,
  liveConfigVersionKey,
  liveConfigEpochKey,
  splitLiveConfigV3,
  type CampaignDecisionBlockV3,
  type LiveConfig,
  type LiveConfigCacheSource,
  type ObserveConfigCache,
} from "./live-config-cache";
import { l1RevalidationDue, l1SnapshotUrl, parseL1Snapshot, type LiveConfigL1Snapshot } from "./live-config-l1";

const cfg = (over: Partial<LiveConfig> = {}): LiveConfig =>
  ({
    campaign: { id: 1, default_offer_id: "offer-1", default_source_id: "src-1" },
    campaignConfig: { campaignId: "1", state: "active", flowRotation: "weighted" },
    flows: [],
    runtimeSettings: { main: {}, bots: {}, privacy: { allowCollectingData: false } },
    sourceAliases: {},
    ...over,
  }) as LiveConfig;

function memKv() {
  const store = new Map<string, string>();
  const getMock = vi.fn(async (k: string, _o?: unknown) => store.get(k) ?? null);
  const putMock = vi.fn(async (k: string, v: string, _o?: unknown) => {
    store.set(k, v);
  });
  const delMock = vi.fn(async (k: string) => {
    store.delete(k);
  });
  const cache = {
    get: (k: string, o?: unknown) => (o === undefined ? getMock(k) : getMock(k, o)),
    put: (k: string, v: string, o?: unknown) => (o === undefined ? putMock(k, v) : putMock(k, v, o)),
    delete: (k: string) => delMock(k),
  };
  return { store, cache, getMock, putMock, delMock };
}
type MemKv = ReturnType<typeof memKv>;

function makeEnv(over: Record<string, unknown> = {}): { kv: MemKv; env: Env } {
  const kv = memKv();
  const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache, ...over } as unknown as Env;
  return { kv, env };
}

function fakeCaches() {
  const store = new Map<string, Response>();
  const api = {
    match: vi.fn(async (url: string) => store.get(url) ?? undefined),
    put: vi.fn(async (url: string, res: Response) => {
      store.set(url, res);
    }),
    delete: vi.fn(async (url: string) => store.delete(url)),
  };
  (globalThis as { caches?: unknown }).caches = { open: vi.fn(async () => api) };
  return { api, store };
}
function clearCaches(): void {
  (globalThis as { caches?: unknown }).caches = undefined;
}

const tracked = () => {
  const sources: LiveConfigCacheSource[] = [];
  return { sources, onSource: (s: LiveConfigCacheSource) => sources.push(s) };
};

/** 收集 config_reads 观测；latest(part) 取该 part 最后一次观测（与 click.ts 的覆盖语义一致）。 */
function observeCollector() {
  const reads: Array<{
    part: Parameters<ObserveConfigCache>[0];
    state: Parameters<ObserveConfigCache>[1];
    token?: string | null;
    ms?: number;
  }> = [];
  const latest = (part: Parameters<ObserveConfigCache>[0]) => [...reads].reverse().find((r) => r.part === part);
  const observe: ObserveConfigCache = (part, state, token, ms) => {
    reads.push({ part, state, ...(token === undefined ? {} : { token }), ...(ms === undefined ? {} : { ms }) });
  };
  return { reads, latest, observe };
}

/** 收集 defer 任务，便于断言后台重验行为。 */
function deferCollector() {
  const tasks: Promise<unknown>[] = [];
  return { defer: (t: Promise<unknown>) => void tasks.push(t), settle: () => Promise.allSettled(tasks) };
}

async function seedSnapshot(
  caches: ReturnType<typeof fakeCaches>,
  campaignId: string,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
): Promise<void> {
  const split = splitLiveConfigV3(snapshot.version, snapshot.config!);
  await caches.api.put(globalRulesApiUrl(snapshot.version), new Response(JSON.stringify(split.globalBlock)));
  await caches.api.put(
    l1SnapshotUrl(campaignId),
    new Response(JSON.stringify({ version: snapshot.version, token: snapshot.token, config: split.campaignBlock })),
  );
}

async function seedKvConfigV3(
  kv: MemKv,
  key: string,
  version: string,
  config: LiveConfig,
): Promise<CampaignDecisionBlockV3> {
  const split = splitLiveConfigV3(version, config!);
  await kv.cache.put(globalRulesCacheKey(version), JSON.stringify(split.globalBlock));
  await kv.cache.put(key, JSON.stringify(split.campaignBlock));
  return split.campaignBlock;
}

async function seedKvLatestV3(
  kv: MemKv,
  campaignId: string,
  snapshot: LiveConfigL1Snapshot<LiveConfig>,
): Promise<CampaignDecisionBlockV3> {
  const split = splitLiveConfigV3(snapshot.version, snapshot.config!);
  await kv.cache.put(globalRulesCacheKey(snapshot.version), JSON.stringify(split.globalBlock));
  await kv.cache.put(
    liveConfigLatestKey(campaignId),
    JSON.stringify({ version: snapshot.version, token: snapshot.token, config: split.campaignBlock }),
  );
  return split.campaignBlock;
}

async function seedCacheApiConfigV3(
  caches: ReturnType<typeof fakeCaches>,
  url: string,
  version: string,
  config: LiveConfig,
): Promise<CampaignDecisionBlockV3> {
  const split = splitLiveConfigV3(version, config!);
  await caches.api.put(globalRulesApiUrl(version), new Response(JSON.stringify(split.globalBlock)));
  await caches.api.put(url, new Response(JSON.stringify(split.campaignBlock)));
  return split.campaignBlock;
}

beforeEach(() => {
  clearCaches();
  resetLiveConfigCacheMemos();
});

describe("live-config-l1 纯函数", () => {
  it("稳定 URL 不含 version/token，冷 isolate 可直接构造", () => {
    expect(l1SnapshotUrl("64")).toBe("https://livecfg.internal/__livecfg/v3/latest/64");
    expect(l1SnapshotUrl("64", "https://p.isuyee.com")).toBe("https://p.isuyee.com/__livecfg/v3/latest/64");
  });

  it("形状校验：选择器字段与 config 领域校验都通过才接受", () => {
    const isCfg = (v: unknown): v is LiveConfig => !!v && typeof v === "object" && "campaign" in v;
    expect(parseL1Snapshot({ version: "vA", token: null, config: cfg() }, isCfg)).not.toBeNull();
    expect(parseL1Snapshot({ version: "vA", token: "t1", config: cfg() }, isCfg)?.token).toBe("t1");
    // 缺 version / version 非字符串 / token 类型错 / config 不合领域形状 → 一律拒绝（回源）
    expect(parseL1Snapshot({ token: null, config: cfg() }, isCfg)).toBeNull();
    expect(parseL1Snapshot({ version: 1, token: null, config: cfg() }, isCfg)).toBeNull();
    expect(parseL1Snapshot({ version: "vA", token: 7, config: cfg() }, isCfg)).toBeNull();
    expect(parseL1Snapshot({ version: "vA", token: null, config: { nope: true } }, isCfg)).toBeNull();
    expect(parseL1Snapshot(null, isCfg)).toBeNull();
    expect(parseL1Snapshot([], isCfg)).toBeNull();
  });

  it("重验节流：首次必发，间隔内跳过，超间隔再发", () => {
    const state = new Map<string, number>();
    expect(l1RevalidationDue(state, "1", 1_000, 5_000)).toBe(true);
    state.set("1", 1_000);
    expect(l1RevalidationDue(state, "1", 1_200, 5_000)).toBe(false);
    expect(l1RevalidationDue(state, "1", 6_000, 5_000)).toBe(true);
    // 其他 campaign 独立计时
    expect(l1RevalidationDue(state, "2", 1_200, 5_000)).toBe(true);
  });
});

describe("readLiveClickConfigCached —— L1 快照快路径", () => {
  it("冷 isolate 命中快照：KV 永不返回也照样出 302（热路径不 await 任何 KV 读）", async () => {
    // KV get 永不 resolve：若热路径仍 await 选择器/内容，这里会挂死。
    const hangingKv = {
      get: () => new Promise<string | null>(() => {}),
      put: async () => {},
      delete: async () => {},
    };
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: hangingKv } as unknown as Env;
    const caches = fakeCaches();
    await seedSnapshot(caches, "1", { version: "vA", token: null, config: cfg() });
    const t = tracked();
    const noopDefer = (_task: Promise<unknown>) => {};
    const loader = vi.fn(async () => {
      throw new Error("不应触发 D1 loader");
    });

    const hit = await readLiveClickConfigCached(env, "1", "replica", loader, t.onSource, undefined, noopDefer);

    expect(hit).toEqual(cfg());
    expect(loader).not.toHaveBeenCalled();
    expect(t.sources).toEqual(["l1"]);
  });

  it("快照命中时热路径不读 KV 内容键（仅后台重验读两个选择器键）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("1"), "t1");
    await seedSnapshot(caches, "1", { version: "vA", token: "t1", config: cfg() });
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      undefined,
      undefined,
      d.defer,
    );
    await d.settle();

    const keys = kv.getMock.mock.calls.map((c) => c[0]);
    expect(keys).not.toContain(liveConfigCacheKey("vA", "1"));
    expect([...keys].sort()).toEqual([liveConfigEpochKey("1"), liveConfigVersionKey].sort());
  });

  it("快照命中后播种 memo：同 isolate 后续点击 0 I/O（回报 memo）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedSnapshot(caches, "1", { version: "vA", token: null, config: cfg() });
    const d = deferCollector();
    const loader = vi.fn(async () => cfg());

    await readLiveClickConfigCached(env, "1", "replica", loader, undefined, undefined, d.defer);
    const t = tracked();
    const second = await readLiveClickConfigCached(env, "1", "replica", loader, t.onSource, undefined, d.defer);

    expect(second).toEqual(cfg());
    expect(t.sources).toEqual(["memo"]);
    expect(loader).not.toHaveBeenCalled();
    await d.settle();
  });

  it("开关 off → 回退权威路径（读 KV 选择器），不读快照", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_L1_SNAPSHOT: "off" });
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedSnapshot(caches, "1", { version: "vA", token: null, config: cfg() });
    const t = tracked();
    const d = deferCollector();
    const loader = vi.fn(async () => cfg());

    await readLiveClickConfigCached(env, "1", "replica", loader, t.onSource, undefined, d.defer);

    expect(t.sources).not.toContain("l1");
    expect(kv.getMock).toHaveBeenCalled();
    await d.settle();
  });

  it("无 defer（非 302 热路径）→ 不走快照，避免无界陈旧", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedSnapshot(caches, "1", { version: "vA", token: null, config: cfg() });
    const t = tracked();
    const loader = vi.fn(async () => cfg());

    await readLiveClickConfigCached(env, "1", "replica", loader, t.onSource);

    expect(t.sources).not.toContain("l1");
    expect(kv.getMock).toHaveBeenCalled();
  });

  it("快照形状损坏 → 视为未命中，走权威路径", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await caches.api.put(l1SnapshotUrl("1"), new Response(JSON.stringify({ version: "vA", token: null })));
    const t = tracked();
    const d = deferCollector();
    const loader = vi.fn(async () => cfg());

    await readLiveClickConfigCached(env, "1", "replica", loader, t.onSource, undefined, d.defer);

    expect(t.sources).not.toContain("l1");
    expect(kv.getMock).toHaveBeenCalled();
    await d.settle();
  });

  it("后台重验：选择器未变 → 保留快照", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("1"), "t1");
    await seedSnapshot(caches, "1", { version: "vA", token: "t1", config: cfg() });
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      undefined,
      undefined,
      d.defer,
    );
    await d.settle();

    expect(caches.store.has(l1SnapshotUrl("1"))).toBe(true);
  });

  it("后台重验：代次已变 → 删除本 colo 快照，下一击走权威路径", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("1"), "tNEW");
    await seedSnapshot(caches, "1", { version: "vA", token: "tOLD", config: cfg() });
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      undefined,
      undefined,
      d.defer,
    );
    await d.settle();

    expect(caches.store.has(l1SnapshotUrl("1"))).toBe(false);
  });

  it("后台重验：全局 version 已变 → 删除本 colo 快照", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vNEW");
    await seedSnapshot(caches, "1", { version: "vOLD", token: null, config: cfg() });
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      undefined,
      undefined,
      d.defer,
    );
    await d.settle();

    expect(caches.store.has(l1SnapshotUrl("1"))).toBe(false);
  });

  it("回源 D1 后回填快照（配置 + 选择器）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      undefined,
      undefined,
      d.defer,
    );
    await d.settle();

    const raw = caches.store.get(l1SnapshotUrl("1"));
    expect(raw).toBeDefined();
    const parsed = parseL1Snapshot(await raw!.json(), isCampaignDecisionBlockV3);
    expect(parsed?.version).toBe("vA");
    expect(parsed?.token).toBeNull();
    expect(parsed?.config).toEqual(splitLiveConfigV3("vA", cfg()!).campaignBlock);
  });

  it("L1 开关关闭时回源不写快照", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_L1_SNAPSHOT: "off" });
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      undefined,
      undefined,
      d.defer,
    );
    await d.settle();

    expect(caches.store.has(l1SnapshotUrl("1"))).toBe(false);
  });

  it("KV 命中后补写 L1 快照（否则本 colo 永远停在 KV 路径）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    const expectedBlock = await seedKvConfigV3(kv, liveConfigCacheKey("vA", "1"), "vA", cfg());
    const t = tracked();
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      t.onSource,
      undefined,
      d.defer,
    );
    await d.settle();

    expect(t.sources).toEqual(["kv"]);
    const raw = caches.store.get(l1SnapshotUrl("1"));
    expect(raw).toBeDefined();
    const parsed = parseL1Snapshot(await raw!.json(), isCampaignDecisionBlockV3);
    expect(parsed?.version).toBe("vA");
    expect(parsed?.config).toEqual(expectedBlock);
  });

  it("Cache API 命中后同样补写 L1 快照（稳定键，供后续冷 isolate 跳过 KV 选择器）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedCacheApiConfigV3(caches, "https://livecfg.internal/__livecfg/v3/vA/1", "vA", cfg());
    const t = tracked();
    const d = deferCollector();

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
      t.onSource,
      undefined,
      d.defer,
    );
    await d.settle();

    expect(t.sources).toEqual(["cache"]);
    expect(caches.store.has(l1SnapshotUrl("1"))).toBe(true);
  });

  it("无 defer 时命中 KV/Cache API 不写快照（避免无界陈旧）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedKvConfigV3(kv, liveConfigCacheKey("vA", "1"), "vA", cfg());

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
    );

    expect(caches.store.has(l1SnapshotUrl("1"))).toBe(false);
  });

  it("L1 命中后续期快照；半个 TTL 内再次命中不再写（节流）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedSnapshot(caches, "1", { version: "vA", token: null, config: cfg() });
    const d = deferCollector();
    const loader = vi.fn(async () => cfg());
    const l1Puts = () => caches.api.put.mock.calls.filter(([u]) => u === l1SnapshotUrl("1")).length;
    const seeded = l1Puts(); // seedSnapshot 自身也是一次 put，作为基线

    await readLiveClickConfigCached(env, "1", "replica", loader, undefined, undefined, d.defer);
    await d.settle();
    expect(l1Puts()).toBe(seeded + 1);

    // 推进到选择器 memo 过期（>5s）但仍在半个 L1 TTL（1800s）内 → 再次走 L1，但不重复续期
    const base = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(base + 6_000);
    try {
      await readLiveClickConfigCached(env, "1", "replica", loader, undefined, undefined, d.defer);
      await d.settle();
    } finally {
      spy.mockRestore();
    }
    expect(l1Puts()).toBe(seeded + 1);
  });

  it("内容键 KV 读带长 cacheTtl；选择器读不带（保持编辑传播上界不变）", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "1800" });
    await kv.cache.put(liveConfigVersionKey, "vA");
    await seedKvConfigV3(kv, liveConfigCacheKey("vA", "1"), "vA", cfg());

    await readLiveClickConfigCached(
      env,
      "1",
      "replica",
      vi.fn(async () => cfg()),
    );

    const contentCall = kv.getMock.mock.calls.find(([k]) => k === liveConfigCacheKey("vA", "1"));
    expect(contentCall?.[1]).toEqual({ cacheTtl: 1800 });
    const selectorCalls = kv.getMock.mock.calls.filter(
      ([k]) => k === liveConfigVersionKey || k === liveConfigEpochKey("1"),
    );
    expect(selectorCalls.length).toBeGreaterThan(0);
    for (const call of selectorCalls) expect(call[1]).toBeUndefined();
  });

  it("Phase 3 单键冷读：冷 colo L1 miss 时读 livecfg:v3:latest:<id> 直接返回，避免 2 轮串行 KV 往返", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "3600" });
    const snapshot: LiveConfigL1Snapshot<LiveConfig> = {
      version: "v-single",
      token: null,
      config: cfg({ campaign: { id: 59, default_offer_id: "offer-59", default_source_id: "src-59" } as never }),
    };
    await seedKvLatestV3(kv, "59", snapshot);
    const loader = vi.fn(async () => cfg());
    const sources: LiveConfigCacheSource[] = [];
    const deferred: Promise<unknown>[] = [];
    const defer = (p: Promise<unknown>) => {
      deferred.push(p);
    };

    const out = await readLiveClickConfigCached(env, "59", "replica", loader, (s) => sources.push(s), undefined, defer);

    expect(out?.campaign).toMatchObject({ id: 59 });
    expect(loader).not.toHaveBeenCalled();
    expect(sources).toEqual(["kv"]);
    // 响应返回前热路径只读单键快照 + 共享全局块，绝不读 versioned 内容键（后台重验经 defer 异步进行）
    expect(kv.getMock.mock.calls[0]?.[0]).toBe("livecfg:v3:latest:59");
    expect(kv.getMock.mock.calls[0]?.[1]).toEqual({ cacheTtl: 3600 });
    expect(kv.getMock.mock.calls.some(([k]) => k === liveConfigCacheKey("v-single", "59"))).toBe(false);
    await Promise.allSettled(deferred);
  });
});

// #1511：冷 colo LiveConfig cfgSrc=kv 130–216ms 的根因回归。
// 生产证据（AE report4 400 击）：17 击 `version=memo` 后仍串行读 epoch KV（118–328ms）+ 内容 KV（2–305ms），
// 其中 TPE/PHX c61 首次点击 215ms/130ms 即为此路径；2 击 cfg=memo 仍付 epoch KV 74/208ms。
// 原因：同一 isolate 里任意点击（常是另一 Campaign 的 L1 命中）都会播种全局 versionMemo，
// 旧逻辑用 `!memoVersionValid` 把本 Campaign 的 L1/单键 latest 快路径一并跳过。
describe("readLiveClickConfigCached —— #1511 快路径不被其他 Campaign 的 version memo 旁路", () => {
  it("其他 Campaign 的 L1 命中播种 version memo 后，本 Campaign 仍命中 L1（cfg-src=l1，不读 epoch KV）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("59"), "t59");
    await kv.cache.put(liveConfigEpochKey("61"), "t61");
    await seedSnapshot(caches, "59", {
      version: "vA",
      token: "t59",
      config: cfg({ campaign: { id: 59 } as never }),
    });
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "t61",
      config: cfg({ campaign: { id: 61 } as never }),
    });
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();

    // 第一击（c59）L1 命中 → 播种全局 versionMemo 与 epochMemo[59]。
    const first = tracked();
    const head = await readLiveClickConfigCached(env, "59", "replica", loader, first.onSource, undefined, d.defer);
    expect(head?.campaign).toMatchObject({ id: 59 });
    expect(first.sources).toEqual(["l1"]);
    await d.settle();

    // 第二击（c61）同 isolate：旧实现因 version memo 有效跳过 L1 → epoch KV → 内容 KV/D1；
    // 现在应直接命中 c61 的 colo-local L1 快照。
    kv.getMock.mockClear();
    const second = tracked();
    const obs = observeCollector();
    const out = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      loader,
      second.onSource,
      undefined,
      d.defer,
      obs.observe,
    );

    expect(out?.campaign).toMatchObject({ id: 61 });
    expect(second.sources).toEqual(["l1"]);
    expect(loader).not.toHaveBeenCalled();
    expect(obs.latest("l1")?.state).toBe("hit");
    expect(obs.latest("version")?.state).toBe("l1");
    expect(obs.latest("epoch")?.state).toBe("l1");
    // 热路径返回前不读 epoch / latest / 内容 KV（后台重验经 defer 稍后执行）。
    expect(kv.getMock.mock.calls.some(([k]) => k === liveConfigEpochKey("61") || k === liveConfigLatestKey("61"))).toBe(
      false,
    );
    await d.settle();
  });

  it("version memo 已播种、本 Campaign 无 L1 → 走单键 latest（1 次 KV，cfg-src=kv）并回填 L1", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "3600" });
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("59"), "t59");
    await kv.cache.put(liveConfigEpochKey("61"), "t61");
    await seedSnapshot(caches, "59", {
      version: "vA",
      token: "t59",
      config: cfg({ campaign: { id: 59 } as never }),
    });
    await seedKvLatestV3(kv, "61", { version: "vA", token: "t61", config: cfg({ campaign: { id: 61 } as never }) });
    // 权威 epoch 分片内容键另放一份不同配置：证明热路径走 latest，而不是 epoch+内容两轮串行 KV。
    await seedKvConfigV3(kv, "livecfg:v3:vA:t61:61", "vA", cfg({ campaign: { id: 999 } as never }));
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();

    // c59 的 L1 命中播种全局 versionMemo（同 isolate 后续 c61 点击的触发条件）。
    await readLiveClickConfigCached(env, "59", "replica", loader, undefined, undefined, d.defer);
    await d.settle();
    kv.getMock.mockClear();

    const t = tracked();
    const obs = observeCollector();
    const out = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      loader,
      t.onSource,
      undefined,
      d.defer,
      obs.observe,
    );

    expect(out?.campaign).toMatchObject({ id: 61 });
    expect(t.sources).toEqual(["kv"]);
    expect(loader).not.toHaveBeenCalled();
    // 热路径第一次 KV 读必须是稳定单键 latest（不是 epoch 选择器读）。
    expect(kv.getMock.mock.calls[0]?.[0]).toBe(liveConfigLatestKey("61"));
    expect(kv.getMock.mock.calls[0]?.[1]).toEqual({ cacheTtl: 3600 });
    expect(obs.latest("l1")?.state).toBe("miss");
    expect(obs.latest("kv")?.state).toBe("hit");
    expect(obs.latest("version")?.state).toBe("kv");
    expect(obs.latest("epoch")?.state).toBe("kv");
    await d.settle();

    // latest 命中后回填本 colo L1；>5s 后再点命中 L1，不再读 latest/内容 KV。
    expect(caches.store.has(l1SnapshotUrl("61"))).toBe(true);
    const base = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(base + 6_000);
    try {
      kv.getMock.mockClear();
      const later = tracked();
      const again = await readLiveClickConfigCached(env, "61", "replica", loader, later.onSource, undefined, d.defer);
      expect(again?.campaign).toMatchObject({ id: 61 });
      expect(later.sources).toEqual(["l1"]);
      expect(kv.getMock.mock.calls.some(([k]) => k === liveConfigLatestKey("61") || k === "livecfg:v3:vA:t61:61")).toBe(
        false,
      );
      await d.settle();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("内容 memo 有效但 epoch memo 超出 SWR：不 await epoch KV，改走 L1 快路径", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("59"), "t59");
    await kv.cache.put(liveConfigEpochKey("61"), "t61");
    await seedSnapshot(caches, "59", {
      version: "vA",
      token: "t59",
      config: cfg({ campaign: { id: 59 } as never }),
    });
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "t61",
      config: cfg({ campaign: { id: 61 } as never }),
    });
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();

    const t0 = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      // T0：c61 L1 命中播种 versionMemo/epochMemo[61] 与内容 memo（内容 memo TTL=300s）。
      await readLiveClickConfigCached(env, "61", "replica", loader, undefined, undefined, d.defer);
      await d.settle();
      // T0+41s：epochMemo[61] 超出 SWR（5s+30s），但内容 memo 仍有效；
      // 此时 c59 的 L1 命中把 versionMemo 刷新为新鲜。
      nowSpy.mockReturnValue(t0 + 41_000);
      await readLiveClickConfigCached(env, "59", "replica", loader, undefined, undefined, d.defer);
      await d.settle();
      kv.getMock.mockClear();
      const t = tracked();
      const obs = observeCollector();
      const out = await readLiveClickConfigCached(
        env,
        "61",
        "replica",
        loader,
        t.onSource,
        undefined,
        d.defer,
        obs.observe,
      );

      expect(out?.campaign).toMatchObject({ id: 61 });
      expect(t.sources).toEqual(["l1"]);
      expect(loader).not.toHaveBeenCalled();
      // 旧实现：version memo 有效 → 跳过 L1 → await epoch KV（74–208ms）→ 才命中 memo。
      expect(obs.latest("version")?.state).toBe("l1");
      expect(obs.latest("epoch")?.state).toBe("l1");
      await d.settle();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("version+epoch memo 都新鲜且内容 memo 有效 → 仍 0 KV 命中 memo", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "t61");
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "t61",
      config: cfg({ campaign: { id: 61 } as never }),
    });
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();
    await readLiveClickConfigCached(env, "61", "replica", loader, undefined, undefined, d.defer);
    await d.settle();

    kv.getMock.mockClear();
    const t = tracked();
    const out = await readLiveClickConfigCached(env, "61", "replica", loader, t.onSource, undefined, d.defer);
    expect(out?.campaign).toMatchObject({ id: 61 });
    expect(t.sources).toEqual(["memo"]);
    expect(kv.getMock).not.toHaveBeenCalled();
    expect(loader).not.toHaveBeenCalled();
    await d.settle();
  });

  it("快照与新鲜 version 冲突（旧 vOLD vs 权威 vNEW）→ 拒绝旧快照并回权威路径", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vNEW");
    await kv.cache.put(liveConfigEpochKey("61"), "t61");
    await seedSnapshot(caches, "61", {
      version: "vOLD",
      token: "t61",
      config: cfg({ campaign: { id: 111 } as never }),
    });
    const newCfg = cfg({ campaign: { id: 222 } as never });
    await seedCacheApiConfigV3(caches, "https://livecfg.internal/__livecfg/v3/vNEW/t61/61", "vNEW", newCfg);
    // 模拟同 isolate 已读到权威新版本（versionMemo 新鲜）。
    expect(await readLiveConfigVersion(env)).toBe("vNEW");
    const d = deferCollector();
    const t = tracked();
    const obs = observeCollector();
    const out = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      vi.fn(async () => cfg()),
      t.onSource,
      undefined,
      d.defer,
      obs.observe,
    );
    expect(out?.campaign).toMatchObject({ id: 222 });
    expect(t.sources).toEqual(["cache"]);
    expect(obs.latest("l1")?.state).toBe("stale");
    await d.settle();
  });

  it("快照与新鲜 epoch 冲突（旧 tOLD vs 权威 tNEW）→ 拒绝旧快照并回权威路径", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "tNEW");
    await seedCacheApiConfigV3(
      caches,
      "https://livecfg.internal/__livecfg/v3/vA/tNEW/61",
      "vA",
      cfg({ campaign: { id: 222 } as never }),
    );
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "tOLD",
      config: cfg({ campaign: { id: 111 } as never }),
    });
    // 本 isolate 刚读到权威代次 tNEW（epochMemo 新鲜），但 L1 快照仍指向 tOLD。
    expect(await readCampaignEpoch(env, "61")).toEqual({ status: "known", token: "tNEW" });
    const d = deferCollector();
    const t = tracked();
    const obs = observeCollector();
    const out = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      vi.fn(async () => cfg()),
      t.onSource,
      undefined,
      d.defer,
      obs.observe,
    );
    expect(out?.campaign).toMatchObject({ id: 222 });
    expect(t.sources).toEqual(["cache"]);
    expect(obs.latest("l1")?.state).toBe("stale");
    await d.settle();
  });

  it("单键 latest 命中后后台重验换代：删旧 latest 并回填新 L1/memo，下一击 0ms 命中新配置", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "tOLD");
    await seedKvLatestV3(kv, "61", { version: "vA", token: "tOLD", config: cfg({ campaign: { id: 111 } as never }) });
    // 编辑后权威代次与内容已更新（latest 尚未被 prewarm 覆盖）。
    await kv.cache.put(liveConfigEpochKey("61"), "tNEW");
    await seedCacheApiConfigV3(
      caches,
      "https://livecfg.internal/__livecfg/v3/vA/tNEW/61",
      "vA",
      cfg({ campaign: { id: 222 } as never }),
    );
    const d = deferCollector();

    const first = tracked();
    const stale = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      vi.fn(async () => cfg({ campaign: { id: 222 } as never })),
      first.onSource,
      undefined,
      d.defer,
    );
    // 最坏陈旧窗口 = 本 colo 的第一击（与既有 L1 语义一致），随后后台重验删旧 latest 并回填新配置。
    expect(stale?.campaign).toMatchObject({ id: 111 });
    expect(first.sources).toEqual(["kv"]);
    await d.settle();
    expect(kv.store.has(liveConfigLatestKey("61"))).toBe(false); // 旧 latest 未复用 → 删除
    const revalidated = parseL1Snapshot(
      await caches.store.get(l1SnapshotUrl("61"))!.json(),
      (v): v is LiveConfig => !!v && typeof v === "object" && "campaign" in v,
    );
    expect(revalidated?.version).toBe("vA");
    expect(revalidated?.token).toBe("tNEW");
    expect(revalidated?.config?.campaign).toMatchObject({ id: 222 });

    // 下一击：新配置已在 liveConfigMemo/L1，直接 0 KV 命中（不再穿透 KV）。
    kv.getMock.mockClear();
    const second = tracked();
    const fresh = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      vi.fn(async () => cfg({ campaign: { id: 222 } as never })),
      second.onSource,
      undefined,
      d.defer,
    );
    expect(fresh?.campaign).toMatchObject({ id: 222 });
    expect(second.sources).toEqual(["memo"]);
    expect(kv.getMock).not.toHaveBeenCalled();
    await d.settle();
  });

  it("最近一次版本读取失败（versionMemo=null）→ 不吃旧 L1 快照，回 D1 权威兜底", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "t61",
      config: cfg({ campaign: { id: 111 } as never }),
    });
    expect(await readLiveConfigVersion(env)).toBeNull();
    const fresh = cfg({ campaign: { id: 222 } as never });
    const loader = vi.fn(async () => fresh);
    const d = deferCollector();
    const t = tracked();
    const obs = observeCollector();
    const out = await readLiveClickConfigCached(
      env,
      "61",
      "replica",
      loader,
      t.onSource,
      undefined,
      d.defer,
      obs.observe,
    );
    expect(out?.campaign).toMatchObject({ id: 222 });
    expect(t.sources).toEqual(["d1"]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(obs.latest("l1")?.state).toBe("stale");
    expect(kv.store.has(liveConfigLatestKey("61"))).toBe(false);
    await d.settle();
  });

  it("内容 memo 在 SWR 宽限期内且 L1 缺失 → 仍返回旧值并后台刷新，不被 latest 快路径改写", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_CACHE_TTL: "300", CONFIG_SELECTOR_SWR_SEC: "30" });
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "t61");
    const oldCfg = cfg({ campaign: { id: 111 } as never });
    const newCfg = cfg({ campaign: { id: 222 } as never });
    await seedSnapshot(caches, "61", { version: "vA", token: "t61", config: oldCfg });
    await seedKvConfigV3(kv, "livecfg:v3:vA:t61:61", "vA", newCfg);
    await seedKvLatestV3(kv, "61", { version: "vA", token: "t61", config: newCfg });
    const loader = vi.fn(async () => newCfg);
    const d = deferCollector();

    const t0 = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      // T0：L1 命中播种内容 memo（TTL 300s）。
      const first = await readLiveClickConfigCached(env, "61", "replica", loader, undefined, undefined, d.defer);
      expect(first?.campaign).toMatchObject({ id: 111 });
      await d.settle();
      // T0+310s：内容 memo 进入 SWR 宽限期（300–330s）；选择器 memo 仍指向 vA/t61，并模拟 L1 条目被逐出。
      nowSpy.mockReturnValue(t0 + 310_000);
      expect(await readLiveConfigVersion(env)).toBe("vA");
      expect(await readCampaignEpoch(env, "61")).toEqual({ status: "known", token: "t61" });
      caches.store.delete(l1SnapshotUrl("61"));
      const t = tracked();
      const out = await readLiveClickConfigCached(env, "61", "replica", loader, t.onSource, undefined, d.defer);
      expect(out?.campaign).toMatchObject({ id: 111 });
      expect(t.sources).toEqual(["memo"]);
      await d.settle();

      // 后台 SWR 刷新已用新内容回填 memo：下一击拿到新值（仍 0 KV）。
      const later = tracked();
      nowSpy.mockReturnValue(t0 + 311_000);
      const refreshed = await readLiveClickConfigCached(
        env,
        "61",
        "replica",
        loader,
        later.onSource,
        undefined,
        d.defer,
      );
      expect(refreshed?.campaign).toMatchObject({ id: 222 });
      expect(later.sources).toEqual(["memo"]);
      await d.settle();
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// #1511 评论追加：revalidateL1Selector 发现换代后不再「删后不补」——拉取新配置原地写回 L1 + memo，
// 失败保留删除让下一击走权威路径；陈旧窗口仍为「每 colo 第一击 + 节流 5s 重验」，不新增。
describe("revalidateL1Selector —— 换代回填（删后补回）", () => {
  const asConfig = isCampaignDecisionBlockV3;

  it("重验换代（epoch 变化）→ 从 push-on-write KV 内容键拉取新配置，原地替换 L1 + memo；下一击 0ms", async () => {
    const { kv, env } = makeEnv({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "3600" });
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "tNEW");
    const oldCfg = cfg({ campaign: { id: 111 } as never });
    const newCfg = cfg({ campaign: { id: 222 } as never });
    await seedSnapshot(caches, "61", { version: "vA", token: "tOLD", config: oldCfg });
    // 模拟 push-on-write：保存路径已写入新代次 KV 内容键；旧 latest 仍指向旧快照。
    await seedKvConfigV3(kv, "livecfg:v3:vA:tNEW:61", "vA", newCfg);
    await seedKvLatestV3(kv, "61", { version: "vA", token: "tOLD", config: oldCfg });
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();

    const first = tracked();
    const stale = await readLiveClickConfigCached(env, "61", "replica", loader, first.onSource, undefined, d.defer);
    // 第一击仍按既有 L1 契约返回旧值（陈旧窗口 = 每 colo 第一击），同时后台重验回填新配置。
    expect(stale?.campaign).toMatchObject({ id: 111 });
    expect(first.sources).toEqual(["l1"]);
    await d.settle();

    const snapshot = parseL1Snapshot(await caches.store.get(l1SnapshotUrl("61"))!.json(), asConfig);
    expect(snapshot?.version).toBe("vA");
    expect(snapshot?.token).toBe("tNEW");
    expect(snapshot?.config?.campaign).toMatchObject({ id: 222 });
    expect(kv.store.has(liveConfigLatestKey("61"))).toBe(false); // 旧 latest 未复用 → 删除
    // 重验里的 latest 读是权威裸读（不带 cacheTtl），避免长边缘缓存旧值误删新 latest。
    const latestCalls = kv.getMock.mock.calls.filter(([k]) => k === liveConfigLatestKey("61"));
    expect(latestCalls.length).toBeGreaterThan(0);
    for (const call of latestCalls) expect(call).toHaveLength(1);

    // 下一击：新配置已在 memo，0 KV 命中（不再穿透 KV）。
    kv.getMock.mockClear();
    const second = tracked();
    const fresh = await readLiveClickConfigCached(env, "61", "replica", loader, second.onSource, undefined, d.defer);
    expect(fresh?.campaign).toMatchObject({ id: 222 });
    expect(second.sources).toEqual(["memo"]);
    expect(kv.getMock).not.toHaveBeenCalled();
    await d.settle();
  });

  it("重验换代（全局 version 变化）→ 复用保存路径已写的新 latest 并保留（不误删 fresh latest）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vNEW");
    const oldCfg = cfg({ campaign: { id: 111 } as never });
    const newCfg = cfg({ campaign: { id: 222 } as never });
    await seedSnapshot(caches, "61", { version: "vOLD", token: null, config: oldCfg });
    // 保存/预热路径已写入新选择器 latest（version=vNEW、token=null）。
    await seedKvLatestV3(kv, "61", { version: "vNEW", token: null, config: newCfg });
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();

    const first = tracked();
    const stale = await readLiveClickConfigCached(env, "61", "replica", loader, first.onSource, undefined, d.defer);
    expect(stale?.campaign).toMatchObject({ id: 111 });
    expect(first.sources).toEqual(["l1"]);
    await d.settle();

    // 新 latest 被复用并保留（不删除），L1 已被新配置原地替换。
    const keptLatest = kv.store.get(liveConfigLatestKey("61"));
    expect(keptLatest).toBeTruthy();
    const parsedLatest = parseL1Snapshot(JSON.parse(keptLatest!), asConfig);
    expect(parsedLatest?.version).toBe("vNEW");
    expect(parsedLatest?.config?.campaign).toMatchObject({ id: 222 });
    const snapshot = parseL1Snapshot(await caches.store.get(l1SnapshotUrl("61"))!.json(), asConfig);
    expect(snapshot?.version).toBe("vNEW");
    expect(snapshot?.token).toBeNull();
    expect(snapshot?.config?.campaign).toMatchObject({ id: 222 });

    kv.getMock.mockClear();
    const second = tracked();
    const fresh = await readLiveClickConfigCached(env, "61", "replica", loader, second.onSource, undefined, d.defer);
    expect(fresh?.campaign).toMatchObject({ id: 222 });
    expect(second.sources).toEqual(["memo"]);
    expect(kv.getMock).not.toHaveBeenCalled();
    await d.settle();
  });

  it("重验换代但新配置拉取失败 → 保留删除，下一击走权威路径（不服务旧快照）", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "tNEW");
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "tOLD",
      config: cfg({ campaign: { id: 111 } as never }),
    });
    await seedKvLatestV3(kv, "61", { version: "vA", token: "tOLD", config: cfg({ campaign: { id: 111 } as never }) });
    const newCfg = cfg({ campaign: { id: 222 } as never });
    const loader = vi.fn(async () => newCfg);
    const d = deferCollector();

    const first = tracked();
    const stale = await readLiveClickConfigCached(env, "61", "replica", loader, first.onSource, undefined, d.defer);
    expect(stale?.campaign).toMatchObject({ id: 111 });
    expect(first.sources).toEqual(["l1"]);
    await d.settle();
    // 无 latest/内容键/Cache API、DB={}（D1 不可用）→ 回填失败：L1 与旧 latest 都保持删除。
    expect(caches.store.has(l1SnapshotUrl("61"))).toBe(false);
    expect(kv.store.has(liveConfigLatestKey("61"))).toBe(false);
    expect(loader).not.toHaveBeenCalled(); // 后台回填不走测试 loader；DB={} 使 D1 回源失败

    // 下一击走权威路径：不服务旧快照，loader 返回新配置。
    const second = tracked();
    const fresh = await readLiveClickConfigCached(env, "61", "replica", loader, second.onSource, undefined, d.defer);
    expect(fresh?.campaign).toMatchObject({ id: 222 });
    expect(second.sources).toEqual(["d1"]);
    expect(loader).toHaveBeenCalledTimes(1);
    await d.settle();
  });

  it("重验换代回填时 L1 写入失败 → 不落旧快照；memo 回填新配置，下一击仍 0ms", async () => {
    const { kv, env } = makeEnv();
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "tNEW");
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "tOLD",
      config: cfg({ campaign: { id: 111 } as never }),
    });
    await seedKvLatestV3(kv, "61", { version: "vA", token: "tNEW", config: cfg({ campaign: { id: 222 } as never }) });
    const loader = vi.fn(async () => cfg());
    const d = deferCollector();
    caches.api.put.mockRejectedValueOnce(new Error("cache put down"));

    const first = tracked();
    const stale = await readLiveClickConfigCached(env, "61", "replica", loader, first.onSource, undefined, d.defer);
    expect(stale?.campaign).toMatchObject({ id: 111 });
    expect(first.sources).toEqual(["l1"]);
    await d.settle();

    // 旧 L1 已删；新 L1 写入被 Cache API 拒绝（writeCacheJson 静默）→ L1 保持删除，不落旧值。
    expect(caches.store.has(l1SnapshotUrl("61"))).toBe(false);
    // 新配置已进 liveConfigMemo，且 fresh latest 被保留。
    expect(kv.store.has(liveConfigLatestKey("61"))).toBe(true);
    kv.getMock.mockClear();
    const second = tracked();
    const fresh = await readLiveClickConfigCached(env, "61", "replica", loader, second.onSource, undefined, d.defer);
    expect(fresh?.campaign).toMatchObject({ id: 222 });
    expect(second.sources).toEqual(["memo"]);
    expect(kv.getMock).not.toHaveBeenCalled();
    await d.settle();
  });

  it("重验回填后选择器 SWR 语义不变：宽限期内 0ms 返回旧选择器并后台刷新", async () => {
    const { kv, env } = makeEnv({ CONFIG_SELECTOR_MEMO_MS: "5000", CONFIG_SELECTOR_SWR_SEC: "30" });
    const caches = fakeCaches();
    await kv.cache.put(liveConfigVersionKey, "vA");
    await kv.cache.put(liveConfigEpochKey("61"), "tNEW");
    await seedSnapshot(caches, "61", {
      version: "vA",
      token: "tOLD",
      config: cfg({ campaign: { id: 111 } as never }),
    });
    await seedKvConfigV3(kv, "livecfg:v3:vA:tNEW:61", "vA", cfg({ campaign: { id: 222 } as never }));
    const d = deferCollector();
    const t0 = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      await readLiveClickConfigCached(
        env,
        "61",
        "replica",
        vi.fn(async () => cfg()),
        undefined,
        undefined,
        d.defer,
      );
      await d.settle(); // 重验回填完成：memos=vA/tNEW，L1/memo=新配置
      const snapshot = parseL1Snapshot(await caches.store.get(l1SnapshotUrl("61"))!.json(), asConfig);
      expect(snapshot?.token).toBe("tNEW");

      // 进入选择器 SWR 宽限期（>5s 且 ≤35s）：权威值已变，但应 0ms 返回旧值并后台刷新。
      nowSpy.mockReturnValue(t0 + 10_000);
      await kv.cache.put(liveConfigVersionKey, "vB");
      await kv.cache.put(liveConfigEpochKey("61"), "tNEWER");
      const tasks: Promise<unknown>[] = [];
      const defer = (p: Promise<unknown>) => void tasks.push(p);
      expect(await readLiveConfigVersion(env, defer)).toBe("vA");
      expect(await readCampaignEpoch(env, "61", defer)).toEqual({ status: "known", token: "tNEW" });
      expect(tasks).toHaveLength(2);
      await Promise.allSettled(tasks);
      expect(await readLiveConfigVersion(env)).toBe("vB");
      expect(await readCampaignEpoch(env, "61")).toEqual({ status: "known", token: "tNEWER" });
    } finally {
      nowSpy.mockRestore();
    }
  });
});
