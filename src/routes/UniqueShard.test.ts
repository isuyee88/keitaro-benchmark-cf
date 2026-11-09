// UniqueShard DO 单测：直接实例化类。vitest.config.ts 把 cloudflare:workers alias 到
// src/lib/testing/cloudflare-workers-stub.ts（构造器只存 ctx/env），node 环境可 extends 直构。
// ctx 最小假实现：storage = Map 承载 get/put（DO 用到的子集）+ id.name（构造器读命名分片标记）。
// 覆盖 #135：TTL 可配（界内 repeat/过期判新）、bindVisitors 键隔离（s/sl/slo）、持久化键形态。
import { afterEach, describe, it, expect, vi } from "vitest";
import { UniqueShard } from "../durable/UniqueShard";

function makeShard(getOverride?: (key: string, map: Map<string, unknown>) => Promise<unknown>): {
  shard: UniqueShard;
  map: Map<string, unknown>;
  list: ReturnType<typeof vi.fn>;
} {
  const map = new Map<string, unknown>();
  const list = vi.fn(
    async (opts: { prefix: string; startAfter?: string; limit: number }) =>
      new Map(
        [...map]
          .filter(([key]) => key.startsWith(opts.prefix) && key > (opts.startAfter ?? ""))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, opts.limit),
      ),
  );
  const storage = {
    get: async <T>(key: string): Promise<T | undefined> =>
      (getOverride ? await getOverride(key, map) : map.get(key)) as T | undefined,
    put: async (key: string, value: unknown): Promise<void> => {
      map.set(key, value);
    },
    delete: async (key: string): Promise<boolean> => map.delete(key),
    list,
    transaction: async <T>(operation: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> => {
      const before = new Map(map);
      try {
        return await operation(storage as unknown as DurableObjectTransaction);
      } catch (error) {
        map.clear();
        for (const [key, value] of before) map.set(key, value);
        throw error;
      }
    },
  };
  const ctx = {
    storage,
    id: { name: "test-shard" },
  };
  return { shard: new UniqueShard(ctx as never, {} as never), map, list };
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

describe("#135 atomic Regular Flow visitor binding", () => {
  const request = (over: Record<string, unknown> = {}) => ({
    visitorKey: "a".repeat(64),
    generation: "save-1",
    eligibleFlowIds: ["A", "B"],
    newFlowId: "A",
    ttlSeconds: 10,
    ...over,
  });

  it("concurrent requests agree on the first selection and keep binding separate from uniqueness", async () => {
    const { shard, map } = makeShard();
    const results = await Promise.all([
      shard.selectVisitorFlow(request()),
      shard.selectVisitorFlow(request({ newFlowId: "B" })),
    ]);
    expect(results).toEqual([{ flowId: "A" }, { flowId: "A" }]);
    expect((await shard.isUnique("ip", "ua")).isUnique).toBe(true);
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(1);
  });

  it("renews sliding expiry, survives a new shard instance and expires to a fresh selection", async () => {
    const { shard, map } = makeShard();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.selectVisitorFlow(request());
    clock.mockReturnValue(10_000);
    expect(await shard.selectVisitorFlow(request({ newFlowId: "B" }))).toEqual({ flowId: "A" });
    const storage = {
      get: async (key: string) => map.get(key),
      put: async (key: string, value: unknown) => {
        map.set(key, value);
      },
      list: async () => new Map(),
      delete: async (key: string) => map.delete(key),
      transaction: async <T>(fn: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> =>
        fn(storage as unknown as DurableObjectTransaction),
    };
    const cold = new UniqueShard({ storage, id: { name: "test-shard" } } as never, {} as never);
    clock.mockReturnValue(19_000);
    expect(await cold.selectVisitorFlow(request({ newFlowId: "B" }))).toEqual({ flowId: "A" });
    clock.mockReturnValue(29_000);
    expect(await cold.selectVisitorFlow(request({ newFlowId: "B" }))).toEqual({ flowId: "B" });
  });

  it("does not manufacture a binding without a valid new candidate", async () => {
    const { shard, map } = makeShard();
    expect(await shard.selectVisitorFlow(request({ newFlowId: null }))).toEqual({ flowId: null });
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(0);
  });

  it("invalidates generations and forbidden flows, accepting weight-zero existing flows supplied by the route", async () => {
    const { shard } = makeShard();
    await shard.selectVisitorFlow(request());
    expect(await shard.selectVisitorFlow(request({ newFlowId: null }))).toEqual({ flowId: "A" });
    expect(await shard.selectVisitorFlow(request({ generation: "save-2", newFlowId: "B" }))).toEqual({ flowId: "B" });
    expect(await shard.selectVisitorFlow(request({ generation: "save-2", eligibleFlowIds: ["A"] }))).toEqual({
      flowId: "A",
    });
  });

  it("cleans at most 32 expired records per request and never touches uniqueness keys", async () => {
    const { shard, map, list } = makeShard();
    map.set("visitor_binding_meta:v1", { count: 40, cursor: "" });
    for (let i = 0; i < 40; i++)
      map.set(`visitor_binding:v1:${i.toString().padStart(64, "0")}`, {
        flowId: "A",
        generation: "save-1",
        expiresAt: 0,
      });
    map.set("seen_ip_ua|ip\0ua", 1);
    await shard.selectVisitorFlow(request());
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ prefix: "visitor_binding:v1:", limit: 32 }));
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(9);
    expect(map.get("seen_ip_ua|ip\0ua")).toBe(1);
  });

  it("enforces the record cap without evicting active browser bindings", async () => {
    const { shard, map } = makeShard();
    map.set("visitor_binding_meta:v1", { count: 50_000, cursor: "" });
    await expect(shard.selectVisitorFlow(request())).rejects.toThrow("Visitor binding capacity exceeded");
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(0);
  });

  it("advances cleanup when capacity rejects a new browser so later expired pages remain reclaimable", async () => {
    const { shard, map } = makeShard();
    map.set("visitor_binding_meta:v1", { count: 50_000, cursor: "" });
    for (let i = 0; i < 33; i++)
      map.set(`visitor_binding:v1:${i.toString().padStart(64, "0")}`, {
        flowId: "A",
        generation: "save-1",
        expiresAt: i < 32 ? Date.now() + 60_000 : 0,
      });
    await expect(shard.selectVisitorFlow(request())).rejects.toThrow("Visitor binding capacity exceeded");
    expect(map.get("visitor_binding_meta:v1")).toMatchObject({
      count: 50_000,
      cursor: `visitor_binding:v1:${"31".padStart(64, "0")}`,
    });
    await expect(shard.selectVisitorFlow(request())).resolves.toEqual({ flowId: "A" });
  });

  it("rejects malformed RPC input before accessing storage", async () => {
    const { shard, list } = makeShard();
    await expect(shard.selectVisitorFlow(request({ visitorKey: "raw browser ID" }))).rejects.toThrow(
      "Invalid visitor binding request",
    );
    await expect(shard.selectVisitorFlow(request({ newFlowId: "outside" }))).rejects.toThrow(
      "Invalid visitor binding request",
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("releases the binding queue after storage failure", async () => {
    let fail = true;
    const { shard } = makeShard(async (key, map) => {
      if (fail) {
        fail = false;
        throw new Error("unavailable");
      }
      return map.get(key);
    });
    const first = shard.selectVisitorFlow(request());
    const second = shard.selectVisitorFlow(request({ newFlowId: "B" }));
    await expect(first).rejects.toThrow("unavailable");
    await expect(second).resolves.toEqual({ flowId: "B" });
  });
});
