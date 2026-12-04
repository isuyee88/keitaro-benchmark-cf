// UniqueSqlCore 的 seen_keys（DO SQLite 双读）路径单测。现有 DO 测试的 storage 用 Map 模拟（无 sql），
// 只覆盖 KV 回退；本文件用一个内存「seen_keys 表」最小实现验证 SQLite 路径的缺表自建与优先读写：
// 缺表 → 首调幂等自建一次 → 走表路径；表已存在 → 不重建；判重写 seen_keys+KV（双写）、重复读走表、
// alarm 的 `DELETE..LIMIT` 与空表不调度 Alarm；无 sql 句柄时 KV 回退语义不变。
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
  /** 触发 DDL 的累计次数（CREATE TABLE + CREATE INDEX 各计 1）。 */
  ddlCalls: () => number;
  hasTable: () => boolean;
} {
  const table = new Map<string, number>();
  const kv = new Map<string, unknown>();
  const alarms: number[] = [];
  let present = exists; // mutable：缺表自建后翻转为 true
  let ddlCount = 0;
  const sql = {
    exec(query: string, ...bindings: unknown[]): Cursor<Record<string, unknown>> {
      if (query.startsWith("SELECT name FROM sqlite_master")) return rows(present ? [{ name: "seen_keys" }] : []);
      if (query.startsWith("CREATE TABLE IF NOT EXISTS seen_keys")) {
        ddlCount += 1;
        present = true;
        return rows([]);
      }
      if (query.startsWith("CREATE INDEX IF NOT EXISTS idx_seen_keys_exp")) {
        ddlCount += 1;
        return rows([]);
      }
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
  return {
    core: new UniqueSqlCore(storage as never),
    storage,
    table,
    kv,
    alarms,
    ddlCalls: () => ddlCount,
    hasTable: () => present,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("UniqueSqlCore seen_keys（SQLite）双读路径", () => {
  it("缺表：首调幂等自建一次并走表路径；后续命中缓存不重复建", async () => {
    const { core, table, kv, ddlCalls, hasTable } = makeSqliteStorage(false);
    expect(hasTable()).toBe(false);
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect(await core.judgeSeen({ key: "K", ttlMs: 1_000 })).toEqual({ isUnique: true });
    expect(hasTable()).toBe(true); // 自建成功
    expect(ddlCalls()).toBe(2); // CREATE TABLE + CREATE INDEX 各一次
    expect(table.get("K")).toBe(2_000); // 自建后走表路径（写表）
    expect(kv.get("K")).toMatchObject({ firstSeen: 1_000, expiresAt: 2_000 }); // 双写 KV 语义不变
    const before = ddlCalls();
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(false); // 重复读走表
    expect(ddlCalls()).toBe(before); // 已缓存，不再重复建表
  });

  it("表已存在：幂等 DDL 恒执行以补建缺失索引（无副作用）", async () => {
    const { core, ddlCalls } = makeSqliteStorage(true);
    await core.provisioned(true);
    // 恒执行幂等 DDL（CREATE TABLE/INDEX IF NOT EXISTS）以修复「表在但索引缺」；2 条均为 no-op。
    expect(ddlCalls()).toBe(2);
    await core.provisioned(true); // force 重探仍幂等
    expect(ddlCalls()).toBe(4);
    // 已存在表不受影响：判重仍走表路径
    const { core: core2, table, kv } = makeSqliteStorage(true);
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    await core2.provisioned(true);
    expect(await core2.judgeSeen({ key: "K", ttlMs: 1_000 })).toEqual({ isUnique: true });
    expect(table.get("K")).toBe(2_000);
    expect(kv.get("K")).toMatchObject({ firstSeen: 1_000, expiresAt: 2_000 }); // 双写语义不变
  });

  it("force 重探在缺表且自建失败后自愈：失败先回退 KV，alarm 冷路径再建成功切表", async () => {
    const base = makeSqliteStorage(false);
    let failDdl = true;
    const failingStorage = {
      ...(base.storage as object),
      sql: {
        exec(query: string, ...bindings: unknown[]) {
          if (query.startsWith("CREATE TABLE IF NOT EXISTS seen_keys")) {
            if (failDdl) {
              failDdl = false; // 第一次失败，第二次成功
              throw new Error("ddl transient error");
            }
          }
          return (base.storage as { sql: { exec(q: string, ...b: unknown[]): unknown } }).sql.exec(query, ...bindings);
        },
      },
    };
    const core = new UniqueSqlCore(failingStorage as never);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    // 首次：自建失败 → 探测 false → 纯 KV 回退，判重语义零变化
    expect(await core.judgeSeen({ key: "K", ttlMs: 1_000 })).toEqual({ isUnique: true });
    expect(base.hasTable()).toBe(false); // 表未被创建
    expect(base.kv.get("K")).toMatchObject({ firstSeen: 1_000, expiresAt: 2_000 }); // 写进 KV（回退）
    // alarm 冷路径 force 重探：自建成功 → 切表路径
    expect(await core.provisioned(true)).toBe(true);
    expect(base.hasTable()).toBe(true);
    expect((await core.judgeSeen({ key: "K", ttlMs: 1_000 })).isUnique).toBe(false); // 表路径判 repeat
    now.mockRestore();
  });

  it("无 sql 句柄：provisioned 恒 false，纯 KV 回退语义不变", async () => {
    const kv = new Map<string, unknown>();
    const storage = {
      get: async <T>(key: string): Promise<T | undefined> => kv.get(key) as T | undefined,
      put: async (key: string, value: unknown): Promise<void> => {
        kv.set(key, value);
      },
      delete: async (key: string): Promise<boolean> => kv.delete(key),
      getAlarm: async (): Promise<number | null> => null,
      setAlarm: async (): Promise<void> => undefined,
    };
    const core = new UniqueSqlCore(storage as never);
    expect(await core.provisioned(true)).toBe(false);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect(await core.judgeSeen({ key: "K", ttlMs: 1_000 })).toEqual({ isUnique: true });
    expect(kv.get("K")).toMatchObject({ firstSeen: 1_000, expiresAt: 2_000 }); // 只写 KV
    expect(await core.judgeSeen({ key: "K", ttlMs: 1_000 })).toEqual({ isUnique: false }); // KV 判 repeat
    now.mockRestore();
  });

  it("表已存在时判重仍走表路径优先（回归）", async () => {
    const { core, table, kv } = makeSqliteStorage(true);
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
