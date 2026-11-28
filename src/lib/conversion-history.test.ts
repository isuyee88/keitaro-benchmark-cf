import { afterEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "./jwt";
import { createTestD1 } from "./testing/sqlite-d1";
import { insertConversion, writeConversion, writePostbackConversion } from "./conversions";
import { defaultRuntimeSettings } from "./runtime-settings";

const record = { conversionId: "audit-tid", clickId: "audit-click", status: "sale", revenue: 10 };
const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
async function database() {
  const db = await createTestD1();
  databases.push(db);
  return db;
}
afterEach(() => databases.splice(0).forEach((db) => db.close()));
async function history(db: any) {
  return (await db.prepare("SELECT * FROM conversion_status_history ORDER BY id").all()).results;
}

describe("durable conversion status audit", () => {
  it("records an import and each accepted raw/type transition, but not exact replay or amount-only changes", async () => {
    const db = await database();
    await writeConversion(db, record);
    await writeConversion(db, { ...record, status: "rejected" });
    await writePostbackConversion(db, record);
    await writePostbackConversion(db, { ...record, revenue: 20 });
    await writePostbackConversion(db, { ...record, status: "rejected" });
    await writePostbackConversion(db, { ...record, status: "rejected" });
    await writePostbackConversion(db, { ...record, status: "rejected", statusRaw: "refund" });
    const rows = await history(db);
    expect(rows).toHaveLength(3);
    expect(
      rows.map((row: any) => [row.from_conversion_type, row.to_conversion_type, row.to_status_raw, row.source]),
    ).toEqual([
      [null, "sale", "sale", "import"],
      ["sale", "rejected", "rejected", "postback"],
      ["rejected", "rejected", "refund", "postback"],
    ]);
    expect(rows.every((row: any) => Number.isFinite(Date.parse(row.observed_at)))).toBe(true);
  });

  it("keeps the original signed click time separate from imported conversion time and context capture", async () => {
    const db = await database();
    const clickDatetime = "2026-11-27T12:00:00.000Z";
    await writePostbackConversion(db, { ...record, clickDatetime, createdAt: "2026-11-28T12:00:00.000Z" } as any);
    await writePostbackConversion(db, { ...record, clickDatetime: "2026-11-28T11:00:00.000Z" } as any);
    expect(await db.prepare("SELECT click_datetime,created_at FROM conversions").first()).toEqual({
      click_datetime: clickDatetime,
      created_at: "2026-11-28T12:00:00.000Z",
    });
    const query = await db.prepare("SELECT * FROM conversions").first();
    const res = await app.request(
      `/api/admin/conversions?since_iso=2026-11-01T00:00:00Z&conversion_id=${record.conversionId}`,
      await auth(),
      environment(db),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.rows[0]).toMatchObject({ id: query.id, clickDatetime, contextCapturedAt: null });
  });

  it("rolls audit back together with conversion and outbox on a later batch failure", async () => {
    const db = await database();
    db.raw.exec(
      "CREATE TRIGGER reject_context BEFORE INSERT ON conversion_context_jobs BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
    );
    await expect(
      writePostbackConversion(db, { ...record, campaignId: "1", offerId: "2" }, [
        { method: "GET", url: "https://example.test/pb" },
      ]),
    ).rejects.toThrow();
    expect(await history(db)).toEqual([]);
    expect((await db.prepare("SELECT count(*) n FROM conversions").first()).n).toBe(0);
    expect((await db.prepare("SELECT count(*) n FROM postback_outbox").first()).n).toBe(0);
  });

  it("does not audit rejected status transitions or attribution conflicts", async () => {
    const db = await database();
    const types = defaultRuntimeSettings().conversionTypes;
    await writePostbackConversion(db, { ...record, status: "trash" }, [], types);
    const rejected = await writePostbackConversion(db, record, [], types);
    expect(rejected.transitionRejected).toBe(true);
    await expect(writePostbackConversion(db, { ...record, clickId: "different" })).rejects.toThrow(
      "attribution conflict",
    );
    expect(await history(db)).toHaveLength(1);
  });

  it("keeps old-worker writes compatible and never invents their missing history", async () => {
    const db = await database();
    await db
      .prepare(
        "INSERT INTO conversions(conversion_id,click_id,conversion_type,status_raw) VALUES ('legacy','old-click','lead','pending')",
      )
      .run();
    await db
      .prepare("UPDATE conversions SET conversion_type='sale',status_raw='paid' WHERE conversion_id='legacy'")
      .run();
    expect(await history(db)).toEqual([]);
    await writePostbackConversion(db, { conversionId: "legacy", clickId: "old-click", status: "rejected" });
    const rows = await history(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      from_conversion_type: "sale",
      from_status_raw: "paid",
      to_conversion_type: "rejected",
      source: "postback",
    });
    await db.prepare("UPDATE conversions SET conversion_type='sale' WHERE conversion_id='legacy'").run();
    expect(await history(db)).toHaveLength(1);
  });

  it("does not turn timestamp enrichment of a legacy replay into an outbound business update", async () => {
    const db = await database();
    const outbox = [{ method: "GET" as const, url: "https://example.test/pb" }];
    await writePostbackConversion(db, record, outbox);
    const before = await db.prepare("SELECT outbound_version,click_datetime FROM conversions").first();
    const replay = await writePostbackConversion(db, { ...record, clickDatetime: "2026-11-28T00:00:00.000Z" }, outbox);
    expect(replay.changes).toBe(0);
    expect(await db.prepare("SELECT outbound_version,click_datetime FROM conversions").first()).toEqual(before);
    expect((await db.prepare("SELECT count(*) n FROM postback_outbox").first()).n).toBe(1);
    expect(await history(db)).toHaveLength(1);
  });

  it("captures the real previous state when a concurrent update commits before the pending batch", async () => {
    const db = await database();
    await writePostbackConversion(db, record);
    let queued: any[] = [];
    let complete: ((value: any) => void) | undefined;
    const delayed = {
      prepare: db.prepare,
      batch: (statements: any[]) => {
        queued = statements;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    };
    const pending = writePostbackConversion(delayed as any, { ...record, status: "rejected" });
    await writePostbackConversion(db, { ...record, status: "lead" });
    complete!(await db.batch(queued));
    await pending;
    expect((await history(db)).map((row: any) => [row.from_conversion_type, row.to_conversion_type])).toEqual([
      [null, "sale"],
      ["sale", "lead"],
      ["lead", "rejected"],
    ]);
  });

  it.each([insertConversion, writeConversion, writePostbackConversion])(
    "reports one changed conversion even when D1 metadata counts trigger writes (%s)",
    async (write) => {
      const db = await database();
      const inflate = (result: any) => ({
        ...result,
        meta: { ...result.meta, changes: (result.meta?.changes ?? 0) * 2 },
      });
      const binding = {
        prepare(sql: string) {
          const statement = db.prepare(sql);
          const wrap = (target: any): any =>
            new Proxy(target, {
              get(object, key) {
                if (key === "bind") return (...values: unknown[]) => wrap(object.bind(...values));
                if (key === "run") return async () => inflate(await object.run());
                const value = object[key];
                return typeof value === "function" ? value.bind(object) : value;
              },
            });
          return wrap(statement);
        },
        batch: (statements: any[]) => db.batch(statements),
      };
      const result = await write(binding as any, record);
      expect(result).toMatchObject({ changes: 1, inserted: true });
    },
  );
});

const SECRET = "conversion-history-test-secret-0123456789";
const environment = (db: any) => ({ DB: db, ADMIN_JWT_SECRET: SECRET }) as any;
async function auth() {
  return { headers: { authorization: `Bearer ${(await signJwt("admin", SECRET)).token}` } };
}
describe("admin conversion history endpoint", () => {
  it("distinguishes unknown legacy history from an unavailable audit database", async () => {
    const db = await database();
    await db.prepare("INSERT INTO conversions(conversion_id,click_id) VALUES('legacy-no-history','old')").run();
    const { id } = await db.prepare("SELECT id FROM conversions WHERE conversion_id='legacy-no-history'").first();
    const path = `/api/admin/conversions/${id}/history`;
    const response = await app.request(path, await auth(), environment(db));
    expect(await response.json()).toEqual({
      ok: true,
      conversionId: "legacy-no-history",
      rows: [],
      nextBeforeId: null,
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    const unavailable = {
      ...db,
      batch: async () => {
        throw new Error("private SQL and connection details");
      },
    };
    const failure = await app.request(path, await auth(), environment(unavailable));
    expect(failure.status).toBe(502);
    expect(await failure.json()).toEqual({ ok: false, error: "conversion history unavailable" });
  });

  it("requires admin and validates row ids and bounded keyset parameters", async () => {
    const db = await database();
    const noAuth = await app.request("/api/admin/conversions/1/history", {}, environment(db));
    expect(noAuth.status).toBe(401);
    for (const suffix of [
      "no/history",
      "0/history",
      "1/history?limit=101",
      "1/history?before_id=-1",
      "1/history?limit=1.5",
    ]) {
      const res = await app.request(`/api/admin/conversions/${suffix}`, await auth(), environment(db));
      expect(res.status, suffix).toBe(400);
    }
    expect((await app.request("/api/admin/conversions/999/history", await auth(), environment(db))).status).toBe(404);
  });

  it("paginates only the requested conversion without duplicate history ids", async () => {
    const db = await database();
    await writePostbackConversion(db, record);
    await writePostbackConversion(db, { ...record, status: "lead" });
    await writePostbackConversion(db, { ...record, status: "rejected" });
    await writePostbackConversion(db, { ...record, conversionId: "other-tid" });
    const { id } = await db.prepare("SELECT id FROM conversions WHERE conversion_id='audit-tid'").first();
    const first = await app.request(`/api/admin/conversions/${id}/history?limit=2`, await auth(), environment(db));
    expect(first.status).toBe(200);
    const page = (await first.json()) as any;
    expect(page.conversionId).toBe(record.conversionId);
    expect(page.rows.map((row: any) => [row.fromConversionType, row.toConversionType, row.source])).toEqual([
      ["lead", "rejected", "postback"],
      ["sale", "lead", "postback"],
    ]);
    expect(page.nextBeforeId).toBe(page.rows[1].id);
    const next = await app.request(
      `/api/admin/conversions/${id}/history?limit=2&before_id=${page.nextBeforeId}`,
      await auth(),
      environment(db),
    );
    const older = (await next.json()) as any;
    expect(older.rows).toHaveLength(1);
    expect(older.rows[0]).toMatchObject({ fromStatus: null, toConversionType: "sale" });
    expect(older.nextBeforeId).toBeNull();
  });
});
