import { afterEach, describe, expect, it, vi } from "vitest";
import { queryAll } from "../infra/db";
import { readD1Bucket, writeD1Buckets } from "./ip-index-d1";
import { createTestD1 } from "./testing/sqlite-d1";

type Database = Awaited<ReturnType<typeof createTestD1>>;
let DB: Database | undefined;
afterEach(() => {
  DB?.close();
  DB = undefined;
  vi.unstubAllGlobals();
});

async function database() {
  DB = await createTestD1();
  return DB;
}

describe("0084 ip_index_buckets migration", () => {
  it("creates the narrow table with PK(generation, family, bucket), CHECK family and reaches latest schema_version", async () => {
    const db = await database();
    const cols = (db.raw.prepare("PRAGMA table_info(ip_index_buckets)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toEqual(["generation", "family", "bucket", "payload"]);

    const version = db.raw.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as {
      value: string;
    };
    expect(version.value).toBe("1.71.0");

    // family CHECK 约束生效：只允许 v4 / v6。
    expect(() =>
      db.raw
        .prepare("INSERT INTO ip_index_buckets (generation, family, bucket, payload) VALUES ('g', 'v5', '1', '[]')")
        .run(),
    ).toThrow();
  });
});

describe("writeD1Buckets / readD1Bucket", () => {
  it("把一批桶 INSERT 进 ip_index_buckets", async () => {
    const db = await database();
    const written = await writeD1Buckets(db, "g-1", [
      { family: "v4", bucket: "3", payload: "[]" },
      { family: "v6", bucket: "26001f00", payload: "[]" },
    ]);
    expect(written.written).toBe(2);
    const rows = await queryAll<{ family: string; bucket: string }>(
      db,
      "SELECT family, bucket FROM ip_index_buckets ORDER BY family, bucket",
    );
    expect(rows).toEqual([
      { family: "v4", bucket: "3" },
      { family: "v6", bucket: "26001f00" },
    ]);
  });

  it("重复 (gen,family,bucket) 不产生新行（幂等 ON CONFLICT DO NOTHING）", async () => {
    const db = await database();
    await writeD1Buckets(db, "g-1", [{ family: "v4", bucket: "3", payload: "[]" }]);
    const second = await writeD1Buckets(db, "g-1", [{ family: "v4", bucket: "3", payload: "[x]" }]);
    expect(second.written).toBe(0);
    const rows = await queryAll<{ n: unknown }>(db, "SELECT COUNT(*) AS n FROM ip_index_buckets");
    expect(Number(rows[0].n)).toBe(1);
  });

  it("空批不触库", async () => {
    const db = await database();
    await expect(writeD1Buckets(db, "g-1", [])).resolves.toEqual({ written: 0 });
    const rows = await queryAll<{ n: unknown }>(db, "SELECT COUNT(*) AS n FROM ip_index_buckets");
    expect(Number(rows[0].n)).toBe(0);
  });

  it("readD1Bucket 返回 payload；无行返回 null", async () => {
    const db = await database();
    await writeD1Buckets(db, "g-1", [{ family: "v4", bucket: "3", payload: '{"v":2,"e":[]}' }]);
    await expect(readD1Bucket(db, "g-1", "v4", "3")).resolves.toBe('{"v":2,"e":[]}');
    await expect(readD1Bucket(db, "g-1", "v4", "999")).resolves.toBeNull();
    await expect(readD1Bucket(db, "g-other", "v4", "3")).resolves.toBeNull();
    // family 必须参与定位（v6 同 bucket 名不串行）。
    await expect(readD1Bucket(db, "g-1", "v6", "3")).resolves.toBeNull();
  });

  it("readD1Bucket 优先经 hotPathSession(first-unconstrained) 就近副本会话查询", async () => {
    const db = await database();
    const session = { prepare: db.prepare.bind(db) };
    db.withSession = vi.fn(() => session);
    await writeD1Buckets(db, "g-1", [{ family: "v4", bucket: "7", payload: "payload-7" }]);
    await expect(readD1Bucket(db, "g-1", "v4", "7")).resolves.toBe("payload-7");
    expect(db.withSession).toHaveBeenCalledWith("first-unconstrained");
  });
});
