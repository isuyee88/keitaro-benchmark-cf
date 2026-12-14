import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getRuntimeTunablesSync,
  preloadRuntimeTunables,
  readRuntimeTunables,
  resetRuntimeTunables,
  runtimeTunablesSchema,
} from "./runtime-tunables";
import { liveConfigCacheTtlSeconds } from "./live-config-cache";
import {
  botIpdbSyncBudgetMs,
  capacityHighWatermarkTtlMs,
  configSelectorMemoMs,
  contentKvCacheTtlSeconds,
  flowClickCountTtlMs,
  ipdbBucketCacheTtlSeconds,
  l0MemoTtlMs,
  selectorEdgeCacheTtlSeconds,
} from "./env-tuning";
import { type FlagshipBindingLike } from "../core/click-kernel/flags";

function bindingWith(getObjectDetails: FlagshipBindingLike["getObjectDetails"]): FlagshipBindingLike {
  return { getObjectDetails };
}

afterEach(() => {
  resetRuntimeTunables();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("runtime-tunables（Flagship 免部署调参，env 兜底）", () => {
  it("flag 缺失（errorCode / 哨兵默认值）→ null，绝不误判命中", async () => {
    const missing = vi.fn(async (_k: string, def: unknown) => ({ flagKey: "runtime-tunables", value: def }));
    expect(
      await readRuntimeTunables(bindingWith(missing as unknown as FlagshipBindingLike["getObjectDetails"])),
    ).toBeNull();
    expect(getRuntimeTunablesSync()).toBeNull();

    const errored = vi.fn(async () => ({ flagKey: "runtime-tunables", value: {}, errorCode: "flag_not_found" }));
    expect(
      await readRuntimeTunables(bindingWith(errored as unknown as FlagshipBindingLike["getObjectDetails"])),
    ).toBeNull();
  });

  it("真实命中 → 解析并进入 memo；getter 优先使用旗舰值，reset 后回落 env", async () => {
    const details = vi.fn(async (_k: string, _def: unknown) => ({
      flagKey: "runtime-tunables",
      value: {
        configCacheTtlSeconds: 42,
        configSelectorMemoMs: 1_234,
        capacityHighWatermarkTtlSeconds: 7,
        ipdbBucketCacheTtlSeconds: 3_600,
        contentKvCacheTtlSeconds: 120,
        selectorEdgeTtlSeconds: 60,
        flowClickCountTtlMs: 9_000,
        l0TtlMs: 12_000,
        botIpdbSyncBudgetMs: 80,
      },
      reason: "static",
    }));
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const value = await readRuntimeTunables(bindingWith(details as unknown as FlagshipBindingLike["getObjectDetails"]));
    expect(value).toMatchObject({ configCacheTtlSeconds: 42, configSelectorMemoMs: 1_234 });
    // memo 新鲜窗口内：getter 使用旗舰覆盖值（env 被忽略）。
    expect(getRuntimeTunablesSync()).not.toBeNull();
    expect(liveConfigCacheTtlSeconds({ CLICK_CONFIG_CACHE_TTL: "300" } as never)).toBe(42);
    expect(configSelectorMemoMs({ CONFIG_SELECTOR_MEMO_MS: "5000" } as never)).toBe(1_234);
    expect(capacityHighWatermarkTtlMs({ CAPACITY_HIGH_WATERMARK_TTL_SEC: "15" } as never)).toBe(7_000);
    expect(ipdbBucketCacheTtlSeconds({ IPDB_BUCKET_CACHE_TTL_SEC: "86400" } as never)).toBe(3_600);
    expect(contentKvCacheTtlSeconds({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "2592000" } as never)).toBe(120);
    expect(selectorEdgeCacheTtlSeconds({ CONFIG_SELECTOR_EDGE_TTL_SEC: "0" } as never)).toBe(60);
    expect(flowClickCountTtlMs({ FLOW_CLICK_COUNT_TTL_MS: "5000" } as never)).toBe(9_000);
    expect(l0MemoTtlMs()).toBe(12_000);
    // bot_enforce IPDB 预算：Flagship 优先于 env（env 设 0=strict 也被覆盖）。
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "0" } as never)).toBe(80);

    // memo 过期 → env 兜底（行为与今天完全一致）。
    vi.setSystemTime(1_000 + 5_001);
    expect(getRuntimeTunablesSync()).toBeNull();
    expect(liveConfigCacheTtlSeconds({ CLICK_CONFIG_CACHE_TTL: "300" } as never)).toBe(300);
    expect(l0MemoTtlMs()).toBe(15_000);
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "0" } as never)).toBe(0);
    resetRuntimeTunables();
  });

  it("非法结构 fail-open 为 null（不把坏值塞进 TTL 决策）", async () => {
    const bad = vi.fn(async () => ({ flagKey: "runtime-tunables", value: { configCacheTtlSeconds: "oops" } }));
    expect(
      await readRuntimeTunables(bindingWith(bad as unknown as FlagshipBindingLike["getObjectDetails"])),
    ).toBeNull();
    expect(runtimeTunablesSchema.safeParse({ configCacheTtlSeconds: 42 }).success).toBe(true);
  });

  it("botIpdbSyncBudgetMs schema：缺省合法（strict），int 0..1000，越界/小数/非数字拒绝", () => {
    expect(runtimeTunablesSchema.safeParse({}).success).toBe(true);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: 0 }).success).toBe(true);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: 80 }).success).toBe(true);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: 1000 }).success).toBe(true);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: -1 }).success).toBe(false);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: 1001 }).success).toBe(false);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: 80.5 }).success).toBe(false);
    expect(runtimeTunablesSchema.safeParse({ botIpdbSyncBudgetMs: "80" }).success).toBe(false);
  });

  it("botIpdbSyncBudgetMs 越界的 Flagship 值整体 fail-open 为 null（回落 env 默认 strict）", async () => {
    const bad = vi.fn(async () => ({ flagKey: "runtime-tunables", value: { botIpdbSyncBudgetMs: 1001 } }));
    expect(
      await readRuntimeTunables(bindingWith(bad as unknown as FlagshipBindingLike["getObjectDetails"])),
    ).toBeNull();
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "0" } as never)).toBe(0);
  });

  it("preload 后台预热：defer 收到任务，memo 落定后同步 getter 生效", async () => {
    const details = vi.fn(async () => ({
      flagKey: "runtime-tunables",
      value: { configCacheTtlSeconds: 99 },
    }));
    const tasks: Array<Promise<unknown>> = [];
    preloadRuntimeTunables(bindingWith(details as unknown as FlagshipBindingLike["getObjectDetails"]), {
      defer: (t) => tasks.push(t),
    });
    await Promise.allSettled(tasks);
    expect(liveConfigCacheTtlSeconds({ CLICK_CONFIG_CACHE_TTL: "300" } as never)).toBe(99);
  });
});
