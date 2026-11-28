import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion, writePostbackConversion } from "./conversions";

const miniflarePackage: string = "miniflare";
const { Miniflare } = await import(miniflarePackage);

describe("conversion audit in actual workerd D1", () => {
  let runtime: { ready: Promise<URL>; dispose(): Promise<void>; getD1Database(name: string): Promise<D1Database> };
  let db: D1Database;
  beforeAll(async () => {
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "conversion-history-test",
            compatibilityDate: "2026-11-01",
            manifest: {
              mainModule: "index.js",
              modules: {
                "index.js": {
                  type: "esm",
                  contents: "export default {fetch(){return new Response('local audit test')}}",
                },
              },
            },
            env: { DB: { type: "d1", id: "conversion-history-isolated" } },
          },
        },
      ],
    });
    await runtime.ready;
    db = await runtime.getD1Database("DB");
    const schema = await createTestD1();
    try {
      const objects = schema.raw
        .prepare(
          "SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END",
        )
        .all() as { sql: string }[];
      await db.batch(objects.map(({ sql }) => db.prepare(sql)));
    } finally {
      schema.close();
    }
  }, 30_000);
  afterAll(async () => {
    await runtime?.dispose();
  }, 20_000);

  it("keeps legacy metadata unchanged and preserves canonical counts, replay and atomic outbox with audit triggers", async () => {
    const legacy = await db
      .prepare(
        "INSERT INTO conversions(conversion_id,click_id,conversion_type) VALUES('legacy-native','legacy-click','lead')",
      )
      .run();
    expect(legacy.meta.changes).toBe(1);
    expect((await db.prepare("SELECT count(*) n FROM conversion_status_history").first<{ n: number }>())?.n).toBe(0);
    const rec = { conversionId: "native-tid", clickId: "native-click", status: "lead", revenue: 5 };
    const outbox = [{ method: "GET" as const, url: "https://example.test/callback" }];
    expect(await writeConversion(db, rec, outbox)).toMatchObject({ changes: 1, inserted: true });
    expect(await writePostbackConversion(db, { ...rec, status: "sale" }, outbox)).toMatchObject({
      changes: 1,
      inserted: false,
    });
    expect(await writePostbackConversion(db, { ...rec, status: "sale" }, outbox)).toMatchObject({
      changes: 0,
      inserted: false,
    });
    const rows = await db
      .prepare("SELECT from_conversion_type,to_conversion_type,source FROM conversion_status_history ORDER BY id")
      .all();
    expect(rows.results).toEqual([
      { from_conversion_type: null, to_conversion_type: "lead", source: "import" },
      { from_conversion_type: "lead", to_conversion_type: "sale", source: "postback" },
    ]);
    expect((await db.prepare("SELECT count(*) n FROM postback_outbox").first<{ n: number }>())?.n).toBe(2);
    // The rollback writer never changes the audit token: no trigger or count inflation.
    const rollback = await db
      .prepare("UPDATE conversions SET status='rejected',conversion_type='rejected' WHERE conversion_id='native-tid'")
      .run();
    expect(rollback.meta.changes).toBe(1);
    expect((await db.prepare("SELECT count(*) n FROM conversion_status_history").first<{ n: number }>())?.n).toBe(2);
  });
});
