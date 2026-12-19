// live-config-prewarm.test.ts —— #perf-P0-B：Cron 定时预热 active Campaign 的 live-config。
// 覆盖：开关/无 DB 零结果、正常预热写 KV + Cache API + L1 快照、单个失败只计数、
//     选择器不可用 → skipped、数量上限透传到 SQL LIMIT。
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Env } from "../types";

const queryAllMock = vi.fn();
vi.mock("../infra/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  queryAll: (...args: unknown[]) => queryAllMock(...args),
}));

const loadLiveClickConfigMock = vi.fn();
vi.mock("./live-click-config", () => ({
  loadLiveClickConfig: (...args: unknown[]) => loadLiveClickConfigMock(...args),
}));

const { prewarmActiveCampaignConfigs } = await import("./live-config-prewarm");
const { resetLiveConfigCacheMemos, liveConfigVersionKey, prewarmCursorKey } = await import("./live-config-cache");
const { l1SnapshotUrl } = await import("./live-config-l1");

const cfg = () => ({
  campaign: { id: 1 },
  campaignConfig: { campaignId: "1", state: "active" },
  flows: [],
  runtimeSettings: {},
  sourceAliases: {},
});

function memKv(seed: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(seed));
  return {
    store,
    cache: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    },
  };
}

function fakeCaches() {
  const store = new Map<string, Response>();
  const api = {
    match: async (url: string) => store.get(url) ?? undefined,
    put: async (url: string, res: Response) => void store.set(url, res),
    delete: async (url: string) => store.delete(url),
  };
  (globalThis as { caches?: unknown }).caches = { open: async () => api };
  return { store };
}

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { caches?: unknown }).caches = undefined;
  resetLiveConfigCacheMemos();
  queryAllMock.mockResolvedValue([]);
  loadLiveClickConfigMock.mockResolvedValue(cfg());
});

describe("prewarmActiveCampaignConfigs", () => {
  it("开关 off → 零结果且不查 DB", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache, CONFIG_PREWARM_ENABLED: "off" } as unknown as Env;

    expect(await prewarmActiveCampaignConfigs(env)).toEqual({ attempted: 0, warmed: 0, failed: 0, skipped: 0 });
    expect(queryAllMock).not.toHaveBeenCalled();
  });

  it("无 DB → 零结果", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    const env = { DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;

    expect(await prewarmActiveCampaignConfigs(env)).toEqual({ attempted: 0, warmed: 0, failed: 0, skipped: 0 });
    expect(queryAllMock).not.toHaveBeenCalled();
  });

  it("列出的 active Campaign 全部预热：写 KV 内容键 + Cache API + L1 快照", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    const caches = fakeCaches();
    queryAllMock.mockResolvedValue([{ id: 64 }, { id: 61 }]);
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache, TRACKER_ORIGIN: "https://p.isuyee.com" } as unknown as Env;

    const result = await prewarmActiveCampaignConfigs(env);

    expect(result).toEqual({ attempted: 2, warmed: 2, failed: 0, skipped: 0 });
    expect(loadLiveClickConfigMock).toHaveBeenCalledTimes(2);
    // 走 primary 读最新配置（预热必须拿权威值）
    expect(loadLiveClickConfigMock.mock.calls.every((c) => c[2] === "primary")).toBe(true);
    expect(kv.store.has("livecfg:v2:vA:64")).toBe(true);
    expect(kv.store.has("livecfg:v2:vA:61")).toBe(true);
    expect(kv.store.has("livecfg:v2:latest:64")).toBe(true);
    expect(kv.store.has("livecfg:v2:latest:61")).toBe(true);
    expect(caches.store.has(l1SnapshotUrl("64", "https://p.isuyee.com"))).toBe(true);
    expect(caches.store.has(l1SnapshotUrl("61", "https://p.isuyee.com"))).toBe(true);
  });

  it("单个 Campaign 预热抛错 → 只计 failed，其余照常预热", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    queryAllMock.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
    loadLiveClickConfigMock.mockImplementation(async (_db: unknown, id: string) => {
      if (id === "2") throw new Error("d1 down");
      return cfg();
    });
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;

    const result = await prewarmActiveCampaignConfigs(env);

    expect(result).toEqual({ attempted: 3, warmed: 2, failed: 1, skipped: 0 });
  });

  it("选择器不可用（KV 无 version）→ 全部 skipped，不回源 D1", async () => {
    const kv = memKv();
    queryAllMock.mockResolvedValue([{ id: 64 }]);
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;

    const result = await prewarmActiveCampaignConfigs(env);

    expect(result).toEqual({ attempted: 1, warmed: 0, failed: 0, skipped: 1 });
    expect(loadLiveClickConfigMock).not.toHaveBeenCalled();
  });

  it("数量上限透传到 SQL LIMIT（防 D1/KV 用量失控）", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    queryAllMock.mockResolvedValue([]);
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache, CONFIG_PREWARM_MAX_CAMPAIGNS: "7" } as unknown as Env;

    await prewarmActiveCampaignConfigs(env);

    expect(queryAllMock).toHaveBeenCalledTimes(1);
    expect(queryAllMock.mock.calls[0][1]).toContain("click_stats_hourly");
    expect(queryAllMock.mock.calls[0][2]).toHaveLength(4);
    expect(queryAllMock.mock.calls[0][2][3]).toBe(7);
  });

  it("CONFIG_PREWARM_ACTIVE_WINDOW_HOURS=0 时走全量 active 查询且只传 [max]", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    queryAllMock.mockResolvedValue([]);
    const env = {
      DB: {},
      DOMAIN_CONFIG_CACHE: kv.cache,
      CONFIG_PREWARM_MAX_CAMPAIGNS: "7",
      CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "0",
    } as unknown as Env;

    await prewarmActiveCampaignConfigs(env);

    expect(queryAllMock).toHaveBeenCalledTimes(1);
    expect(queryAllMock.mock.calls[0][1]).not.toContain("click_stats_hourly");
    expect(queryAllMock.mock.calls[0][2]).toEqual([7]);
  });

  it("活跃窗口查询失败（如缺表/列）时安全回退全量 active 查询不丢预热", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    queryAllMock
      .mockRejectedValueOnce(new Error("no such table: click_stats_hourly"))
      .mockResolvedValueOnce([{ id: 64 }]);
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;

    const result = await prewarmActiveCampaignConfigs(env, { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });

    expect(queryAllMock).toHaveBeenCalledTimes(2);
    expect(queryAllMock.mock.calls[0][1]).toContain("click_stats_hourly");
    expect(queryAllMock.mock.calls[1][1]).not.toContain("click_stats_hourly");
    expect(result).toEqual({ attempted: 1, warmed: 1, failed: 0, skipped: 0 });
  });

  it("列 active Campaign 失败 → 零结果且不抛错（不阻断 Cron 后续任务）", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    queryAllMock.mockRejectedValue(new Error("d1 down"));
    const env = { DB: {}, DOMAIN_CONFIG_CACHE: kv.cache } as unknown as Env;

    await expect(prewarmActiveCampaignConfigs(env)).resolves.toEqual({
      attempted: 0,
      warmed: 0,
      failed: 0,
      skipped: 0,
    });
  });

  it("#1187 F5 游标轮转：满批写游标，下一轮从 id > cursor 继续并在尾部清空游标", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA" });
    const env = {
      DB: {},
      DOMAIN_CONFIG_CACHE: kv.cache,
      CONFIG_PREWARM_MAX_CAMPAIGNS: "2",
      CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "0",
    } as unknown as Env;

    // 第一轮满批（2/2）：应记录末尾 id=20 到游标键
    queryAllMock.mockResolvedValueOnce([{ id: 10 }, { id: 20 }]);
    expect(await prewarmActiveCampaignConfigs(env)).toEqual({ attempted: 2, warmed: 2, failed: 0, skipped: 0 });
    expect(kv.store.get(prewarmCursorKey)).toBe("20");

    // 第二轮从 id > 20 继续，只返回 1 条（未满批）→ 清空游标
    queryAllMock.mockResolvedValueOnce([{ id: 30 }]);
    expect(await prewarmActiveCampaignConfigs(env)).toEqual({ attempted: 1, warmed: 1, failed: 0, skipped: 0 });
    expect(queryAllMock.mock.calls[1][1]).toContain("AND id > ?");
    expect(queryAllMock.mock.calls[1][2]).toEqual([20, 2]);
    expect(kv.store.has(prewarmCursorKey)).toBe(false);
  });

  it("#1187 F5 游标回绕：游标越界返回空时立即从头部回绕预热不浪费周期", async () => {
    const kv = memKv({ [liveConfigVersionKey]: "vA", [prewarmCursorKey]: "99" });
    const env = {
      DB: {},
      DOMAIN_CONFIG_CACHE: kv.cache,
      CONFIG_PREWARM_MAX_CAMPAIGNS: "2",
      CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "0",
    } as unknown as Env;

    queryAllMock.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1 }]);
    expect(await prewarmActiveCampaignConfigs(env)).toEqual({ attempted: 1, warmed: 1, failed: 0, skipped: 0 });
    expect(queryAllMock).toHaveBeenCalledTimes(2);
    expect(queryAllMock.mock.calls[0][2]).toEqual([99, 2]);
    expect(queryAllMock.mock.calls[1][2]).toEqual([2]);
    expect(kv.store.has(prewarmCursorKey)).toBe(false);
  });
});
