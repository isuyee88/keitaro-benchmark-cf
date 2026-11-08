// UniqueShard DO 单测：直接实例化类。vitest.config.ts 把 cloudflare:workers alias 到
// src/lib/testing/cloudflare-workers-stub.ts（构造器只存 ctx/env），node 环境可 extends 直构。
// ctx 最小假实现：storage = Map 承载 get/put（DO 用到的子集）+ id.name（构造器读命名分片标记）。
// 覆盖 #135：TTL 可配（界内 repeat/过期判新）、bindVisitors 键隔离（s/sl/slo）、持久化键形态。
import { afterEach, describe, it, expect, vi } from "vitest";
import { UniqueShard } from "../durable/UniqueShard";

function makeShard(getOverride?: (key: string, map: Map<string, unknown>) => Promise<unknown>): {
  shard: UniqueShard;
  map: Map<string, unknown>;
} {
  const map = new Map<string, unknown>();
  const ctx = {
    storage: {
      map,
      get: async <T>(key: string): Promise<T | undefined> =>
        (getOverride ? await getOverride(key, map) : map.get(key)) as T | undefined,
      put: async (key: string, value: unknown): Promise<void> => {
        map.set(key, value);
      },
    },
    id: { name: "test-shard" },
  };
  return { shard: new UniqueShard(ctx as never, {} as never), map };
}

afterEach(() => vi.restoreAllMocks());

describe("#135 UniqueShard TTL/bind（对齐 campaign.cookies_ttl / bind_visitors）", () => {
  it("#174 concurrent first hits for one key produce exactly one unique result", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    let reads = 0;
    const { shard, map } = makeShard(async (key, storage) => {
      reads += 1;
      markStarted();
      await gate;
      return storage.get(key);
    });

    const first = shard.isUnique("1.2.3.4", "UA");
    await started;
    const second = shard.isUnique("1.2.3.4", "UA");
    release();

    const results = await Promise.all([first, second]);
    expect(results.map((result) => result.isUnique).sort()).toEqual([false, true]);
    expect(reads).toBe(1);
    expect(map.size).toBe(1);
  });

  it("#174 releases the key queue after storage errors", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    let reads = 0;
    const { shard } = makeShard(async (key, storage) => {
      reads += 1;
      if (reads === 1) {
        markStarted();
        await gate;
        throw new Error("temporary storage failure");
      }
      return storage.get(key);
    });

    const first = shard.isUnique("1.2.3.4", "UA");
    await started;
    const second = shard.isUnique("1.2.3.4", "UA");
    await Promise.resolve();
    expect(reads).toBe(1);

    release();
    await expect(first).rejects.toThrow("temporary storage failure");
    await expect(second).resolves.toMatchObject({ isUnique: true });
    expect(reads).toBe(2);
  });

  it("#174 expired keys start exactly one new window for a concurrent burst", async () => {
    const { shard } = makeShard();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 100 })).isUnique).toBe(true);
    clock.mockReturnValue(1_101);
    const results = await Promise.all(Array.from({ length: 3 }, () => shard.isUnique("1.2.3.4", "UA", { ttlMs: 100 })));
    expect(results.filter((result) => result.isUnique)).toHaveLength(1);
  });

  it("#174 independent bind keys progress while another key waits for storage", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const { shard } = makeShard(async (key, storage) => {
      if (key.endsWith("L1")) {
        markStarted();
        await gate;
      }
      return storage.get(key);
    });
    const first = shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" });
    await started;
    try {
      await expect(shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L2" })).resolves.toMatchObject({
        isUnique: true,
      });
    } finally {
      release();
      await first;
    }
  });

  it("默认 30min：界内第 2 击 repeat，过 30min 后判新", async () => {
    const { shard } = makeShard();
    const t0 = Date.now();
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 29 * 60 * 1000);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 31 * 60 * 1000);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true);
  });

  it("ttlMs 可配：campaign.cookies_ttl=3600s → 2h 后判新（超 TTL）", async () => {
    const { shard } = makeShard();
    const t0 = Date.now();
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 3600 * 1000 })).isUnique).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 2 * 3600 * 1000);
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 3600 * 1000 })).isUnique).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 30 * 60 * 1000); // 界内 repeat
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 3600 * 1000 })).isUnique).toBe(false);
  });

  it("bindVisitors=sl：同 ip_ua 不同 landing 判新；同 landing repeat", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" })).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" })).isUnique).toBe(false);
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L2" })).isUnique).toBe(true);
  });

  it("bindVisitors=slo：landing×offer 组合进键（同 landing 异 offer 判新）", async () => {
    const { shard } = makeShard();
    expect(
      (await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "slo", landingId: "L1", offerId: "O1" })).isUnique,
    ).toBe(true);
    expect(
      (await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "slo", landingId: "L1", offerId: "O1" })).isUnique,
    ).toBe(false);
    expect(
      (await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "slo", landingId: "L1", offerId: "O2" })).isUnique,
    ).toBe(true);
  });

  it("bind 键与默认 ip_ua 键隔离：bind 判新不影响默认键 repeat", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" })).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true); // 默认键独立
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
  });

  it("bindVisitors=s 与无 opts 等价（走默认 ip_ua 键）", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "s" })).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
  });

  it("bind 持久化键带维度：storage 写入 seen_bind 前缀（重启兜底语义）", async () => {
    const { shard, map } = makeShard();
    await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" });
    expect([...map.keys()].some((k) => k.startsWith("seen_bind|sl"))).toBe(true);
  });
});
