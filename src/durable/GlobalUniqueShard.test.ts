// GlobalUniqueShard DO 单测：直接实例化类（vitest.config.ts 把 cloudflare:workers alias 到本地 stub）。
// 覆盖 #347 Phase 2：单键判定、batch 批量、固定窗口 TTL、alarm 清理、并发写回收敛到同一首见。
import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalUniqueShard } from "../durable/GlobalUniqueShard";

function makeShard(): {
  shard: GlobalUniqueShard;
  reopen: () => GlobalUniqueShard;
  map: Map<string, unknown>;
} {
  const map = new Map<string, unknown>();
  let scheduledAlarm: number | null = null;
  const storage = {
    getAlarm: async () => scheduledAlarm,
    setAlarm: async (time: number) => {
      scheduledAlarm = time;
    },
    get: async <T>(key: string): Promise<T | undefined> => map.get(key) as T | undefined,
    put: async (key: string, value: unknown): Promise<void> => {
      map.set(key, value);
    },
    delete: async (key: string): Promise<boolean> => map.delete(key),
    list: vi.fn(
      async (opts: { prefix: string; startAfter?: string; limit: number }) =>
        new Map(
          [...map]
            .filter(([key]) => key.startsWith(opts.prefix) && key > (opts.startAfter ?? ""))
            .sort(([a], [b]) => a.localeCompare(b))
            .slice(0, opts.limit),
        ),
    ),
    transaction: async <T>(operation: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> =>
      operation(storage as unknown as DurableObjectTransaction),
  };
  const ctx = { storage, id: { name: "g3" } };
  const reopen = () => new GlobalUniqueShard(ctx as never, {} as never);
  return { shard: reopen(), reopen, map };
}

afterEach(() => vi.restoreAllMocks());

describe("GlobalUniqueShard 固定窗口判重", () => {
  it("首见判新并标记；同 (ip,ua) 复查转 repeat（固定窗口不续期）", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
    // 不同 UA 是另一身份 → 判新
    expect((await shard.isUnique("1.2.3.4", "UA2")).isUnique).toBe(true);
  });

  it("窗口流逝后判新（mock 时间推进），存活期内 repeat", async () => {
    const { shard } = makeShard();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.isUnique("9.9.9.9", "U");
    now.mockReturnValue(1_000 + 50); // 窗口内 repeat
    expect((await shard.isUnique("9.9.9.9", "U")).isUnique).toBe(false);
    now.mockReturnValue(1_000 + 90_000_000); // 超默认 24h 窗口后判新
    expect((await shard.isUnique("9.9.9.9", "U")).isUnique).toBe(true);
  });

  it("ttlMs 覆盖窗口（clamp 到默认/上限）", async () => {
    const { shard } = makeShard();
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    await shard.isUnique("7.7.7.7", "U", { ttlMs: 60_000 });
    now.mockReturnValue(30_000);
    expect((await shard.isUnique("7.7.7.7", "U", { ttlMs: 60_000 })).isUnique).toBe(false);
    now.mockReturnValue(90_000);
    expect((await shard.isUnique("7.7.7.7", "U", { ttlMs: 60_000 })).isUnique).toBe(true);
  });

  it("isUniqueBatch：一次 RPC 判多键，序一一对应；非法身份跳过（判新）", async () => {
    const { shard } = makeShard();
    await shard.isUnique("1.2.3.4", "A");
    const result = await shard.isUniqueBatch([
      { ip: "1.2.3.4", ua: "A" }, // 已见 → repeat
      { ip: "5.6.7.8", ua: "B" }, // 全新 → 判新
      { ip: "", ua: "bad" }, // 非法 → 跳过判新
    ]);
    expect(result).toEqual([false, true, true]);
  });

  it("持久化：reopen 后同身份仍 repeat（记录落盘）", async () => {
    const { shard, reopen } = makeShard();
    await shard.isUnique("1.2.3.4", "UA");
    const cold = reopen();
    expect((await cold.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
  });

  it("alarm 清理过期 seen 记录；存活记录保留并重排", async () => {
    const { shard, map, reopen } = makeShard();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.isUnique("1.1.1.1", "expired", { ttlMs: 100 });
    await shard.isUnique("2.2.2.2", "alive", { ttlMs: 10_000 });
    now.mockReturnValue(10_000); // 1.1.1.1 过期，2.2.2.2 存活
    const s2 = reopen();
    await s2.alarm();
    const keys = [...map.keys()].filter((k) => k.startsWith("seen:g1:"));
    // 只剩 2.2.2.2 存活记录
    expect(keys).toHaveLength(1);
    expect((await s2.isUnique("1.1.1.1", "expired")).isUnique).toBe(true);
    expect((await s2.isUnique("2.2.2.2", "alive")).isUnique).toBe(false);
  });

  it("并发/repeat 写回收敛到同一首见（per-key queue 串行）", async () => {
    const { shard, reopen } = makeShard();
    await Promise.all([
      shard.isUnique("3.3.3.3", "U", { ttlMs: 1_000 }),
      shard.isUnique("3.3.3.3", "U", { ttlMs: 1_000 }),
    ]);
    const cold = reopen();
    expect((await cold.isUnique("3.3.3.3", "U")).isUnique).toBe(false);
  });
});
