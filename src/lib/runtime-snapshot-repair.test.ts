import { describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { repairRuntimeSnapshots } from "./runtime-snapshot-repair";
import { syncNetworkOffers } from "./offer-config";
import type { Env } from "../types";

function fixture(db: D1Database) {
  const map = new Map<string, string>();
  const get = vi.fn(async (key: string, type?: string) => {
    const value = map.get(key) ?? null;
    return type === "json" && value !== null ? JSON.parse(value) : value;
  });
  const put = vi.fn(async (key: string, value: string) => {
    map.set(key, value);
  });
  const kv = {
    get,
    put,
    delete: async (key: string) => {
      map.delete(key);
    },
    list: async ({ prefix, limit, cursor }: { prefix: string; limit: number; cursor?: string }) => {
      const names = [...map.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = Number(cursor || 0);
      return {
        keys: names.slice(start, start + limit).map((name) => ({ name })),
        list_complete: start + limit >= names.length,
        cursor: String(start + limit),
      };
    },
  };
  return { env: { DB: db, DOMAIN_CONFIG_CACHE: kv, ENVIRONMENT: "test" } as unknown as Env, map, get, put };
}

describe("bounded runtime snapshot repair", () => {
  it("reconciles related Offers after the bounded immediate Network publication page", async () => {
    const db = await createTestD1();
    try {
      await db
        .prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,'Affiliate',?)")
        .bind(JSON.stringify([{ name: "old", value: "{click_id}" }]))
        .run();
      for (let id = 1; id <= 12; id++) {
        await db
          .prepare("INSERT INTO offers(id,name,url,network_id) VALUES(?,?,?,1)")
          .bind(id, `Offer ${id}`, `https://offer-${id}.example`)
          .run();
      }
      const { env, map } = fixture(db);
      await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
      await repairRuntimeSnapshots(env, { kind: "offers", cursor: "10", limit: 10 });
      await db
        .prepare("UPDATE networks SET offer_parameters=? WHERE id=1")
        .bind(JSON.stringify([{ name: "new", value: "{click_id}" }]))
        .run();
      await syncNetworkOffers(env.DOMAIN_CONFIG_CACHE, db, "1");
      expect(JSON.parse(map.get("offer:10")!).networkOfferParameters).toEqual([{ name: "new", value: "{click_id}" }]);
      expect(JSON.parse(map.get("offer:11")!).networkOfferParameters).toEqual([{ name: "old", value: "{click_id}" }]);
      expect(await repairRuntimeSnapshots(env, { kind: "offers", cursor: "10", limit: 10 })).toMatchObject({
        inspected: 2,
        repaired: 2,
        failed: 0,
      });
      expect(JSON.parse(map.get("offer:12")!).networkOfferParameters).toEqual([{ name: "new", value: "{click_id}" }]);
    } finally {
      db.close();
    }
  });

  it("upgrades old Offer snapshots with current Network parameters and clears archived Network parameters", async () => {
    const db = await createTestD1();
    try {
      db.exec(
        'INSERT INTO networks(id,name,offer_parameters) VALUES(1,\'Affiliate\',\'[{"name":"tid","value":"{click_id}"}]\')',
      );
      db.exec("INSERT INTO offers(id,name,url,network_id) VALUES(1,'Offer','https://offer.example',1)");
      const { env, map } = fixture(db);
      map.set(
        "offer:1",
        JSON.stringify({ offerId: "1", url: "https://offer.example", status: "active", redirectType: "302" }),
      );
      expect(await repairRuntimeSnapshots(env, { kind: "offers" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toEqual([{ name: "tid", value: "{click_id}" }]);
      db.exec("UPDATE networks SET archived_at='2026-11-13' WHERE id=1");
      expect(await repairRuntimeSnapshots(env, { kind: "offers", cursor: "" })).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toEqual([]);
    } finally {
      db.close();
    }
  });
  it("rotates to other configuration types before finishing a large entity table", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example')");
      const { env, map } = fixture(db);
      expect(await repairRuntimeSnapshots(env, { limit: 1 })).toMatchObject({ kind: "offers", cursor: "1" });
      expect(await repairRuntimeSnapshots(env, { limit: 1 })).toMatchObject({ kind: "campaigns" });
      expect(map.has("offer:2")).toBe(false);
      expect(await repairRuntimeSnapshots(env, { kind: "offers", limit: 1 })).toMatchObject({
        repaired: 1,
        cursor: "2",
      });
      expect(map.has("offer:2")).toBe(true);
    } finally {
      db.close();
    }
  });
  it("keeps walking later pages when one entry fails and leaves a durable retry marker", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "offer:1") throw new Error("entry failure");
        map.set(key, value);
      });
      const result = await repairRuntimeSnapshots(env, { kind: "offers", limit: 1 });
      expect(result).toMatchObject({ failed: 1, cursor: "1" });
      expect(map.has("runtime:repair:pending:offer:1")).toBe(true);
      expect(await repairRuntimeSnapshots(env, { kind: "offers", limit: 1 })).toMatchObject({ repaired: 1 });
      expect(map.has("offer:2")).toBe(true);
    } finally {
      db.close();
    }
  });
  it("repairs one page of missing offers and resumes without rewriting matching snapshots", async () => {
    const db = await createTestD1();
    try {
      db.exec(
        "INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example'),(3,'three','https://c.example')",
      );
      const { env, map } = fixture(db);
      const matching = JSON.stringify({
        offerName: "one",
        offerValues: {},
        offerId: "1",
        url: "https://a.example",
        status: "active",
        redirectType: "302",
      });
      map.set("offer:1", matching);
      const first = await repairRuntimeSnapshots(env, { kind: "offers", limit: 2 });
      expect(first).toMatchObject({ inspected: 2, repaired: 1, failed: 0, cursor: "2" });
      expect(map.get("offer:1")).toBe(matching);
      expect(map.has("offer:3")).toBe(false);
      const next = await repairRuntimeSnapshots(env, { kind: "offers", cursor: first.cursor, limit: 2 });
      expect(next).toMatchObject({ inspected: 1, repaired: 1, cursor: "" });
      expect(JSON.parse(map.get("offer:3")!)).toMatchObject({ offerId: "3" });
    } finally {
      db.close();
    }
  });

  it("compensates a campaign archive that races the initial repair publication", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "campaign:1" && JSON.parse(value).state === "active") {
          db.exec("UPDATE campaigns SET archived_at='2026-11-11' WHERE id=1");
        }
        map.set(key, value);
      });
      expect(await repairRuntimeSnapshots(env, { kind: "campaigns" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("campaign:1")!).state).toBe("archived");
    } finally {
      db.close();
    }
  });

  it("reports failed archive compensation and retains its page for retry", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "campaign:1") {
          if (JSON.parse(value).state === "archived") throw new Error("KV unavailable");
          db.exec("UPDATE campaigns SET archived_at='2026-11-11' WHERE id=1");
        }
        map.set(key, value);
      });
      const result = await repairRuntimeSnapshots(env, { kind: "campaigns" });
      expect(result).toMatchObject({ failed: 1, repaired: 0, cursor: "" });
      expect(result.errors).toEqual([{ id: "1", code: "snapshot_repair_failed" }]);
      const status = JSON.parse(map.get("runtime:repair:v1:test")!);
      expect(status.lastResult.failed).toBe(1);
    } finally {
      db.close();
    }
  });

  it("rebuilds deleted campaign tombstones without reviving removed campaigns", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one'); DELETE FROM campaigns WHERE id=1");
      const { env, map } = fixture(db);
      const result = await repairRuntimeSnapshots(env, { kind: "campaign_tombstones" });
      expect(result).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("campaign:1")!).state).toBe("archived");
    } finally {
      db.close();
    }
  });

  it("retries a failed compensation even when saving the sweep status also fails", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "runtime:repair:v1:test") throw new Error("status write failed");
        if (key === "campaign:1") {
          if (JSON.parse(value).state === "archived") throw new Error("compensation write failed");
          db.exec("UPDATE campaigns SET archived_at='2026-11-11' WHERE id=1");
        }
        map.set(key, value);
      });
      await expect(repairRuntimeSnapshots(env, { kind: "campaigns" })).rejects.toThrow();
      put.mockImplementation(async (key, value) => {
        map.set(key, value);
      });
      expect(await repairRuntimeSnapshots(env, { kind: "campaigns" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("campaign:1")!).state).toBe("archived");
    } finally {
      db.close();
    }
  });

  it("retries pending repairs even after the source entity has been permanently removed", async () => {
    const db = await createTestD1();
    try {
      const { env, map } = fixture(db);
      map.set("offer:1", '{"url":"https://deleted.example"}');
      map.set("runtime:repair:pending:offer:1", "1");
      expect(await repairRuntimeSnapshots(env, { kind: "pending" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(map.has("offer:1")).toBe(false);
      expect(map.has("runtime:repair:pending:offer:1")).toBe(false);
    } finally {
      db.close();
    }
  });

  describe("#623 offer page initial D1 budget (batch projection)", () => {
    const seedOffers = (db: D1Database, count: number) => {
      for (let id = 1; id <= count; id += 1) {
        db.exec(`INSERT INTO offers (id,name,url) VALUES (${id},'Offer ${id}','https://offer-${id}.example')`);
      }
    };
    /** 只统计语句数（prepare 触发次数）；对 D1 调用计数。 */
    const countStatements = (db: D1Database) => {
      const counts = { prepares: 0 };
      const original = db.prepare.bind(db);
      (db as unknown as { prepare: (sql: string) => ReturnType<typeof db.prepare> }).prepare = (sql: string) => {
        counts.prepares += 1;
        return original(sql);
      };
      return counts;
    };
    /** 注入 Offer 批读（IN 联表查询）失败/畸形：throw / success:false 携结果 / 畸形行；其余语句原样放行。 */
    const interceptBatch = (db: D1Database, mode: "throw" | "fail-result" | "malformed-row") => {
      const original = db.prepare.bind(db);
      (db as unknown as { prepare: (sql: string) => ReturnType<typeof db.prepare> }).prepare = (sql: string) => {
        const stmt = original(sql);
        if (sql.includes("WHERE o.id IN (")) {
          return {
            bind: () => ({
              all: async () => {
                if (mode === "throw") throw new Error("batch down");
                if (mode === "fail-result") return { results: [], success: false };
                return { results: [{}], success: true };
              },
              first: async () => null,
              run: async () => ({ meta: { changes: 1 } }),
            }),
          } as unknown as ReturnType<typeof db.prepare>;
        }
        return stmt;
      };
    };
    /** 在匹配语句的 all() 执行后触发 after()（模拟“该查询返回后”的并发提交）。 */
    const interceptAfter = (db: D1Database, matcher: (sql: string) => boolean, after: () => void) => {
      const original = db.prepare.bind(db);
      (db as unknown as { prepare: (sql: string) => ReturnType<typeof db.prepare> }).prepare = (sql: string) => {
        const stmt = original(sql);
        if (!matcher(sql)) return stmt;
        return {
          bind: (...params: unknown[]) => {
            const bound = (
              stmt.bind as (...a: unknown[]) => {
                all: () => Promise<unknown>;
                first: () => Promise<unknown>;
                run: () => Promise<unknown>;
              }
            ).apply(stmt, params);
            return {
              all: async () => {
                const result = await bound.all();
                after();
                return result;
              },
              first: async () => bound.first(),
              run: async () => bound.run(),
            };
          },
        } as unknown as ReturnType<typeof db.prepare>;
      };
    };
    const businessWrites = (put: ReturnType<typeof vi.fn>) =>
      put.mock.calls.filter(
        ([key]) => String(key).startsWith("offer:") || String(key).startsWith("runtime:repair:pending:"),
      );

    it("healthy 10-row offers page: initial D1 = 2, KV business writes/deletes = 0", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 10);
        const { env, map, put } = fixture(db);
        // 第一遍建立匹配快照（不计入预算）；其推进的游标与 spy 统计需显式复位
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        const counts = countStatements(db);
        const delSpy = vi.fn((key: string) => map.delete(key));
        (env.DOMAIN_CONFIG_CACHE as unknown as { delete: (k: string) => Promise<void> }).delete = async (k: string) => {
          void delSpy(k);
        };
        put.mockClear(); // 计量窗口前清空 warmup 产生的 put 记录
        delSpy.mockClear();
        // 显式 cursor:"" 回到第一页（不依赖运行游标语义求绿）
        const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(result).toMatchObject({ inspected: 10, repaired: 0, failed: 0 });
        expect(counts.prepares).toBe(2); // 目录查询 + 一页批读
        expect(businessWrites(put)).toHaveLength(0); // 快照业务写 0（仅状态检查点）
        const businessDeletes = delSpy.mock.calls
          .map(([k]) => String(k))
          .filter((k) => k.startsWith("offer:") || k.startsWith("runtime:repair:pending:"));
        expect(businessDeletes).toHaveLength(0); // 业务删 0
      } finally {
        db.close();
      }
    });

    it("empty offers page: D1 = 1, no business KV writes", async () => {
      const db = await createTestD1();
      try {
        const { env, put } = fixture(db);
        const counts = countStatements(db);
        const result = await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        expect(result).toMatchObject({ inspected: 0, repaired: 0, failed: 0 });
        expect(counts.prepares).toBe(1); // 仅目录查询；批读为空页不发
        expect(businessWrites(put)).toHaveLength(0);
      } finally {
        db.close();
      }
    });

    it("1-row healthy page: initial D1 = 2 (catalog + batch of one)", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 1);
        const { env } = fixture(db);
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        const counts = countStatements(db);
        const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(result).toMatchObject({ inspected: 1, repaired: 0, failed: 0 });
        expect(counts.prepares).toBe(2);
      } finally {
        db.close();
      }
    });

    it("stale offer under batch fast-path still repairs via fresh-read compensation (before/after reads kept)", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 1);
        const { env, map } = fixture(db);
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 }); // 健康快照
        map.set(
          "offer:1",
          JSON.stringify({ offerId: "1", url: "https://old.example", status: "active", redirectType: "302" }),
        );
        const counts = countStatements(db);
        const result = await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        expect(result).toMatchObject({ repaired: 1, failed: 0 });
        expect(JSON.parse(map.get("offer:1")!)).toMatchObject({ url: "https://offer-1.example" });
        // 目录 1 + 批读 1 + repairEntity 修复前复读 + 写后新鲜复读 = 4
        expect(counts.prepares).toBe(4);
      } finally {
        db.close();
      }
    });

    it("archived offer removed by page sweep; unreferenced offer outside the page untouched", async () => {
      const db = await createTestD1();
      try {
        db.exec(
          "INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example'),(3,'three','https://c.example')",
        );
        const { env, map } = fixture(db);
        map.set("offer:1", '{"offerId":"1","url":"https://a.example","status":"active"}');
        // 归档键必须先 seed 陈旧快照，删除断言才非空断言
        map.set("offer:2", '{"offerId":"2","url":"https://b.example","status":"active"}');
        db.exec("UPDATE offers SET archived_at='2026-11-11' WHERE id=2");
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 2 });
        expect(map.has("offer:1")).toBe(true);
        expect(map.has("offer:2")).toBe(false); // 归档陈旧快照被清
        expect(map.has("offer:3")).toBe(false); // 未入页：保持未引用不变
        await repairRuntimeSnapshots(env, { kind: "offers", cursor: "2", limit: 2 });
        expect(JSON.parse(map.get("offer:3")!)).toMatchObject({ offerId: "3" });
      } finally {
        db.close();
      }
    });

    it("published_offers page keeps non-managed offer keys byte-identical and deletes managed permanent deletions", async () => {
      const db = await createTestD1();
      try {
        db.exec("INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example')");
        const { env, map } = fixture(db);
        map.set("offer:x99", "GARBAGE-NON-MANAGED"); // 非法/非管理前缀键：必须原字节保留、不删除
        map.set("offer:1", '{"url":"https://old.example"}'); // 合法管理 ID：D1 有行 → 修复
        map.set("offer:9", '{"url":"https://deleted.example"}'); // 合法管理 ID：D1 无行 → 永久删除（保留用例）
        const result = await repairRuntimeSnapshots(env, { kind: "published_offers", limit: 10 });
        expect(map.get("offer:x99")).toBe("GARBAGE-NON-MANAGED"); // 非法前缀键原字节、无删
        expect(map.has("offer:9")).toBe(false); // 合法永久删除仍生效
        expect(result).toMatchObject({ inspected: 3, repaired: 2, failed: 0 });
        expect(JSON.parse(map.get("offer:1")!)).toMatchObject({ url: "https://a.example" });
      } finally {
        db.close();
      }
    });

    it("batch read failure or malformed rows degrade to fresh single-row path; healthy rows stay untouched", async () => {
      for (const mode of ["throw", "fail-result", "malformed-row"] as const) {
        const db = await createTestD1();
        try {
          seedOffers(db, 3);
          const { env, map, put } = fixture(db);
          await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 }); // warmup: 健康快照
          const before = [map.get("offer:1"), map.get("offer:2"), map.get("offer:3")];
          interceptBatch(db, mode);
          const counts = countStatements(db);
          const delSpy = vi.fn((key: string) => map.delete(key));
          (env.DOMAIN_CONFIG_CACHE as unknown as { delete: (k: string) => Promise<void> }).delete = async (
            k: string,
          ) => {
            void delSpy(k);
          };
          put.mockClear();
          delSpy.mockClear();
          const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
          expect(result).toMatchObject({ inspected: 3, repaired: 0, failed: 0 });
          expect(
            put.mock.calls.filter(
              ([k]) => String(k).startsWith("offer:") || String(k).startsWith("runtime:repair:pending:"),
            ),
          ).toHaveLength(0);
          expect(delSpy.mock.calls.length).toBe(0);
          // 健康快照原字节不变：失败/畸形批量结果不得被当可信 healthy，也不得当空
          expect([map.get("offer:1"), map.get("offer:2"), map.get("offer:3")]).toEqual(before);
          // 目录 1 + 批读尝试 1 + 每行新鲜单读 3 = 5
          expect(counts.prepares).toBe(5);
        } finally {
          db.close();
        }
      }
    });

    it("fast-path repair compensates a concurrent Offer URL change with a fresh re-read after write", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 1);
        const { env, map, put } = fixture(db);
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        map.set(
          "offer:1",
          JSON.stringify({ offerId: "1", url: "https://old.example", status: "active", redirectType: "302" }),
        );
        put.mockImplementation(async (key: string, value: string) => {
          // 竞争：修理写 offer:1 的瞬间，D1 侧 URL 被并发改掉
          if (key === "offer:1") db.exec("UPDATE offers SET url='https://raced.example' WHERE id=1");
          map.set(key, value);
        });
        const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(result).toMatchObject({ repaired: 1, failed: 0 });
        // 写后新鲜复读吸收并发修改（补偿保留于 fastpath）
        expect(JSON.parse(map.get("offer:1")!)).toMatchObject({ url: "https://raced.example" });
      } finally {
        db.close();
      }
    });

    it("fast-path reflects a later Network parameter change with fresh projection (single repair)", async () => {
      const db = await createTestD1();
      try {
        db.exec(
          'INSERT INTO networks(id,name,offer_parameters) VALUES(1,\'Affiliate\',\'[{"name":"old","value":"{click_id}"}]\')',
        );
        db.exec("INSERT INTO offers(id,name,url,network_id) VALUES(1,'Offer','https://offer.example',1)");
        const { env, map } = fixture(db);
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 }); // 健康快照（old params）
        expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toEqual([{ name: "old", value: "{click_id}" }]);
        db.exec('UPDATE networks SET offer_parameters=\'[{"name":"new","value":"{click_id}"}]\' WHERE id=1');
        const counts = countStatements(db);
        const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(result).toMatchObject({ repaired: 1, failed: 0 });
        expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toEqual([{ name: "new", value: "{click_id}" }]);
        // 目录 1 + 批读 1 + repairEntity 修复前复读 + 写后新鲜复读 = 4
        expect(counts.prepares).toBe(4);
      } finally {
        db.close();
      }
    });

    it("removes paused Network parameters and keeps the healthy ten-offer page within budget", async () => {
      const db = await createTestD1();
      try {
        await db
          .prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,'Affiliate',?)")
          .bind(JSON.stringify([{ name: "click", value: "{click_id}" }]))
          .run();
        seedOffers(db, 10);
        db.exec("UPDATE offers SET network_id=1");
        const { env, map, put } = fixture(db);
        await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toHaveLength(1);
        db.exec("UPDATE networks SET status='paused' WHERE id=1");
        expect(await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 })).toMatchObject({
          inspected: 10,
          repaired: 10,
          failed: 0,
        });
        for (let id = 1; id <= 10; id += 1) {
          expect(JSON.parse(map.get(`offer:${id}`)!).networkOfferParameters).toEqual([]);
        }
        const deletes = vi.fn(async (key: string) => {
          map.delete(key);
        });
        env.DOMAIN_CONFIG_CACHE.delete = deletes;
        const counts = countStatements(db);
        put.mockClear();
        expect(await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 })).toMatchObject({
          inspected: 10,
          repaired: 0,
          failed: 0,
        });
        expect(counts.prepares).toBe(2);
        expect(businessWrites(put)).toHaveLength(0);
        expect(deletes).not.toHaveBeenCalled();
      } finally {
        db.close();
      }
    });

    it("archive committing before the final batch projection is visible this round and gets cleaned", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 1);
        const { env, map } = fixture(db);
        map.set("offer:1", JSON.stringify({ offerId: "1", url: "https://old.invalid", status: "active" }));
        // 目录读返回后、最终批读前归档（KV 发布失败：KV 仍陈旧 active）
        interceptAfter(
          db,
          (sql) => sql.includes("SELECT id FROM offers"),
          () => {
            db.exec("UPDATE offers SET archived_at='2026-11-29' WHERE id=1");
          },
        );
        const result = await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        expect(result).toMatchObject({ repaired: 1, failed: 0 });
        expect(map.has("offer:1")).toBe(false); // 过期 active 快照被清
      } finally {
        db.close();
      }
    });

    it("archive after the final batch projection: this round never writes stale; next published scan converges", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 1);
        const { env, map } = fixture(db);
        // 预热得到真实完整 canonical 快照（buildOfferConfig 全字段），禁止手填缺字段
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
        const canonical = map.get("offer:1")!;
        expect(canonical.length).toBeGreaterThan(0);
        // 最终批读返回后再归档（时间合同允许本轮漏修的窗口）
        interceptAfter(
          db,
          (sql) => sql.includes("WHERE o.id IN ("),
          () => {
            db.exec("UPDATE offers SET archived_at='2026-11-29' WHERE id=1");
          },
        );
        const first = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(first).toMatchObject({ repaired: 0, failed: 0 });
        expect(map.get("offer:1")).toBe(canonical); // 原字节未动：快路径绝不 put 旧值
        // 下一次真实后续 scan（published_offers 页）按 fresh 行收敛清理
        const second = await repairRuntimeSnapshots(env, { kind: "published_offers", limit: 10 });
        expect(second).toMatchObject({ repaired: 1, failed: 0 });
        expect(map.has("offer:1")).toBe(false);
      } finally {
        db.close();
      }
    });

    it("stale snapshot with pending marker under a concurrent edit keeps the original compensation", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 1);
        const { env, map, put } = fixture(db);
        await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 }); // 健康快照
        map.set(
          "offer:1",
          JSON.stringify({ offerId: "1", url: "https://old.example", status: "active", redirectType: "302" }),
        );
        map.set("runtime:repair:pending:offer:1", "1"); // 中断修理意图
        put.mockImplementation(async (key: string, value: string) => {
          if (key === "offer:1") db.exec("UPDATE offers SET url='https://raced.example' WHERE id=1");
          map.set(key, value);
        });
        const counts = countStatements(db);
        const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(result).toMatchObject({ repaired: 1, failed: 0 });
        expect(JSON.parse(map.get("offer:1")!)).toMatchObject({ url: "https://raced.example" }); // 写后新鲜复读吸收并发
        expect(map.has("runtime:repair:pending:offer:1")).toBe(false); // 完成后清理 pending
        expect(counts.prepares).toBe(5); // 补偿预算（非 healthy 预算）：目录1 + IN1 + fresh读1 + 两轮写后新鲜复读2
      } finally {
        db.close();
      }
    });

    it("catalog failure never masquerades as an empty successful page advancing the cursor", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 2);
        const { env, map } = fixture(db);
        const statusBefore = map.get("runtime:repair:v1:test");
        const original = db.prepare.bind(db);
        (db as unknown as { prepare: (sql: string) => ReturnType<typeof db.prepare> }).prepare = (sql: string) => {
          if (sql.includes("SELECT id FROM offers")) {
            return {
              bind: () => ({
                all: async () => {
                  throw new Error("catalog down");
                },
                first: async () => null,
                run: async () => ({ meta: { changes: 0 } }),
              }),
            } as unknown as ReturnType<typeof db.prepare>;
          }
          return original(sql);
        };
        await expect(repairRuntimeSnapshots(env, { kind: "offers", limit: 10 })).rejects.toThrow();
        expect(map.get("runtime:repair:v1:test")).toBe(statusBefore); // 未写状态 → 游标未推进
        expect(map.has("offer:1")).toBe(false);
      } finally {
        db.close();
      }
    });

    it("10 archived offers without snapshots: healthy page, D1 = 2, business writes 0", async () => {
      const db = await createTestD1();
      try {
        for (let id = 1; id <= 10; id += 1) {
          db.exec(
            `INSERT INTO offers (id,name,url,archived_at) VALUES (${id},'A${id}','https://archived-${id}.example','2026-11-11')`,
          );
        }
        const { env, put } = fixture(db);
        const counts = countStatements(db);
        const result = await repairRuntimeSnapshots(env, { kind: "offers", cursor: "", limit: 10 });
        expect(result).toMatchObject({ inspected: 10, repaired: 0, failed: 0 });
        expect(counts.prepares).toBe(2); // 目录 + 批读
        expect(
          put.mock.calls.filter(
            ([k]) => String(k).startsWith("offer:") || String(k).startsWith("runtime:repair:pending:"),
          ),
        ).toHaveLength(0);
      } finally {
        db.close();
      }
    });

    it("KV prefetch single-row failure does not abort the page: same row repairable, others repaired, checkpoint/rotation advance", async () => {
      for (const mode of ["current-once", "pending-once", "always-throw"] as const) {
        const db = await createTestD1();
        try {
          seedOffers(db, 2);
          const { env, map, get } = fixture(db);
          let threw = 0;
          const failKey =
            mode === "pending-once" || mode === "always-throw" ? "runtime:repair:pending:offer:2" : "offer:2";
          get.mockImplementation(async (key: string) => {
            if (key === failKey && (mode === "always-throw" || threw === 0)) {
              threw += 1;
              throw new Error("kv get down");
            }
            return map.get(key) ?? null;
          });
          const result = await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
          if (mode === "always-throw") {
            expect(result).toMatchObject({ inspected: 2, repaired: 1, failed: 1 });
            expect(result.errors).toEqual([{ id: "2", code: "snapshot_repair_failed" }]);
          } else {
            expect(result).toMatchObject({ inspected: 2, repaired: 2, failed: 0 });
          }
          expect(map.has("offer:1")).toBe(true);
          expect(map.has("offer:2")).toBe(mode !== "always-throw");
          expect(map.has("runtime:repair:v1:test")).toBe(true); // checkpoint 已写、轮转前进
          const status = JSON.parse(map.get("runtime:repair:v1:test")!);
          expect(status.kind).toBe("campaigns");
        } finally {
          db.close();
        }
      }
    });

    it("offers catalog success:false is not disguised as an empty successful page advancing the cursor", async () => {
      const db = await createTestD1();
      try {
        seedOffers(db, 2);
        const { env, map } = fixture(db);
        const original = db.prepare.bind(db);
        (db as unknown as { prepare: (sql: string) => ReturnType<typeof db.prepare> }).prepare = (sql: string) => {
          if (sql.includes("SELECT id FROM offers")) {
            return {
              bind: () => ({
                all: async () => ({ results: [], success: false }),
                first: async () => null,
                run: async () => ({ meta: { changes: 0 } }),
              }),
            } as unknown as ReturnType<typeof db.prepare>;
          }
          return original(sql);
        };
        await expect(repairRuntimeSnapshots(env, { kind: "offers", limit: 10 })).rejects.toThrow();
        expect(map.has("runtime:repair:v1:test")).toBe(false); // 未写状态 → 游标未推进
        expect(map.has("offer:1")).toBe(false);
      } finally {
        db.close();
      }
    });
  });
});
