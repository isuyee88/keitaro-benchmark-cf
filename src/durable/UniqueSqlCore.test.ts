// UniqueSqlCore 的 seen_keys（DO SQLite 双读）路径单测。现有 DO 测试的 storage 用 Map 模拟（无 sql），
// 只覆盖 KV 回退；本文件用一个内存「seen_keys 表」最小实现验证迁移后的 SQLite 优先路径：
// provisioned 探测、判重写 seen_keys+KV（双写）、重复读走表、alarm 的 `DELETE..LIMIT` 与空表不调度 Alarm。
import { afterEach, describe, expect, it, vi } from "vitest";
import { UniqueSqlCore } from "./UniqueSqlCore";

interface Cursor<T> {
  toArray(): T[];
  one?(): T;
}
function rows<T>(items: T[]): Cursor<T> & Iterable<T> {
  return {
    toArray: () => items,
    one: () => items[0],
    *[Symbol.iterator]() {
      yield* items;
    },
  };
}

/** 内存 seen_keys 表（k→exp）＋ KV 层，只实现 UniqueSqlCore 用到的 exec/存储子集。 */
function makeSqliteStorage(exists = true): {
  core: UniqueSqlCore;
  storage: unknown;
  table: Map<string, number>;
  kv: Map<string, unknown>;
  alarms: number[];
} {
  const table = new Map<string, number>();
  const kv = new Map<string, unknown>();
  const alarms: number[] = [];
  const sql = {
    exec(query: string, ...bindings: unknown[]): Cursor<Record<string, unknown>> {
      if (query.startsWith("SELECT name FROM sqlite_master")) return rows(exists ? [{ name: "seen_keys" }] : []);
      if (query.startsWith("SELECT exp FROM seen_keys WHERE k = ?")) {
        const exp = table.get(bindings[0] as string);
        return rows(exp !== undefined ? [{ exp }] : []);
      }
      if (query.startsWith("INSERT OR IGNORE INTO seen_keys")) {
        const [k, exp] = bindings as [string, number];
        if (!table.has(k)) table.set(k, exp);
        return rows([]);
      }
      if (query.startsWith("DELETE FROM seen_keys WHERE exp <= ? LIMIT ?")) {
        const [now, limit] = bindings as [number, number];
        for (const key of [...table]
          .filter(([, e]) => e <= now)
          .slice(0, limit)
          .map(([k]) => k))
          table.delete(key);
        return rows([]);
      }
      if (query.startsWith("SELECT COUNT(*) AS c FROM seen_keys")) return rows([{ c: table.size }]);
      throw new Error("unexpected sql: " + query);
    },
  };
  const storage = {
    get: async <T>(key: string): Promise<T | undefined> => kv.get(key) as T | undefined,
    put: async (key: string, value: unknown): Promise<void> => {
      kv.set(key, value);
    },
    delete: async (key: string): Promise<boolean> => kv.delete(key),
    getAlarm: async (): Promise<number | null> => (alarms.length ? alarms[alarms.length - 1] : null),
    setAlarm: async (time: number): Promise<void> => {
      alarms.push(time);
    },
    sql,
  };
  return { core: new UniqueSqlCore(storage as never), storage, table, kv, alarms };
}

afterEach(() => vi.restoreAllMocks());

describe("UniqueSqlCore seen_keys（SQLite）双读路径", () => {
  it("provisioned 探测：表存在返回 true，缺失返回 false", async () => {
    expect(await makeSqliteStorage(true).core.provisioned(true)).toBe(true);
    expect(await makeSqliteStorage(false).core.provisioned(true)).toBe(false);
  });

  it("判重写 seen_keys（INSERT OR IGNORE）+ 双写 KV；重复读走表返回 repeat", async () => {
    const { core, table, kv } = makeSqliteStorage();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(true);
    expect(table.get("K")).toBe(2_000);
    expect(kv.get("K")).toMatchObject({ firstSeen: 1_000, expiresAt: 2_000 }); // 双写
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(false);
    now.mockReturnValue(2_001); // 过期后判新
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(true);
  });

  it("writeMode=sqlite 只写新表不写 KV；read 仍双读回退（表 miss 时读 KV）", async () => {
    const { storage, table, kv } = makeSqliteStorage();
    const core = new UniqueSqlCore(storage as never, { writeMode: "sqlite" });
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(true);
    expect(table.get("K")).toBe(2_000);
    expect(kv.has("K")).toBe(false); // 只写表
    // 表内已见 → 判 repeat（不读 KV）
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(false);
    now.mockReturnValue(2_001);
    // 表内过期 → 回退 KV（预迁移/旧记录）仍可判 repeat
    kv.set("K", { firstSeen: 1_000, expiresAt: 5_000 });
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(false);
  });

  it("alarm 用 DELETE..LIMIT 回收过期行；空表不调度 Alarm，有存活行续排", async () => {
    const { core, table, alarms } = makeSqliteStorage();
    const sw = vi.spyOn(Date, "now").mockReturnValue(1_000);
    table.set("expired", 500);
    table.set("live", 5_000);
    await core.alarm({ sweepKv: async () => false });
    expect(table.has("expired")).toBe(false);
    expect(table.has("live")).toBe(true);
    expect(alarms).toHaveLength(1); // 有存活行 → 续排

    alarms.length = 0;
    table.clear(); // 空表
    await core.alarm({ sweepKv: async () => false });
    expect(alarms).toHaveLength(0); // 空表不调度
    sw.mockRestore();
  });
});
