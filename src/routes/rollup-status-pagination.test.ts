import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("System rollup history pagination", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  const until = "2026-11-13T00:00:00.000Z";
  beforeEach(async () => {
    db = await createTestD1();
    for (let i = 1; i <= 105; i++) {
      const hour = new Date(Date.parse(until) - i * 3600_000).toISOString();
      await db
        .prepare("INSERT INTO rollup_runs(hour_utc,rows,ok,error,updated_at) VALUES(?, ?, ?, ?, ?)")
        .bind(hour, i, i === 105 ? 0 : 1, i === 105 ? "old failure" : null, until)
        .run();
    }
  });
  afterEach(() => db.close());
  const get = (query = "") => adminRequest(`/api/admin/rollup/status?${query}`, {}, { DB: db });

  it("walks every historical run with a stable unique hour cursor and frozen upper bound", async () => {
    const first = await get(`until_iso=${until}`);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const a = (await first.json()) as any;
    expect(a).toMatchObject({ limit: 48, has_more: true, until_iso: until });
    expect(a.runs).toHaveLength(48);
    expect(a.next_before).toBe(a.runs.at(-1).hour);
    await db.prepare("INSERT INTO rollup_runs(hour_utc,rows,ok,updated_at) VALUES(?,1,1,?)").bind(until, until).run();
    const b = (await (await get(`until_iso=${until}&before=${a.next_before}`)).json()) as any;
    const c = (await (await get(`until_iso=${until}&before=${b.next_before}`)).json()) as any;
    expect(b.runs).toHaveLength(48);
    expect(c.runs).toHaveLength(9);
    expect(c).toMatchObject({ has_more: false, next_before: null });
    expect(c.runs.at(-1)).toMatchObject({ ok: false, error: "old failure" });
    expect(new Set([...a.runs, ...b.runs, ...c.runs].map((row) => row.hour)).size).toBe(105);
    expect(((await (await get(`until_iso=${until}&limit=200`)).json()) as any).runs).toHaveLength(105);
  });

  it.each([
    "limit=0",
    "limit=201",
    "limit=1.2",
    "before=broken",
    "before=2026-11-01T00:30:00.000Z",
    "until_iso=broken",
    "until_iso=2026-02-30T00:00:00.000Z",
  ])("rejects invalid bounds before querying: %s", async (query) => {
    expect((await get(query)).status).toBe(400);
  });

  it("#528 searches past the first page: q matches error text, level filters success", async () => {
    // 唯一失败行在最新 48 页之外（i=105 → 最早的一小时），客户端过滤永远看不到它。
    const q = (await (await get(`until_iso=${until}&q=old%20failure`)).json()) as any;
    expect(q.runs).toHaveLength(1);
    expect(q.runs[0]).toMatchObject({ ok: false, error: "old failure" });
    expect(q.q).toBe("old failure");

    const failed = (await (await get(`until_iso=${until}&level=error`)).json()) as any;
    expect(failed.runs).toHaveLength(1);
    expect(failed.level).toBe("error");

    const ok = (await (await get(`until_iso=${until}&level=ok&limit=200`)).json()) as any;
    expect(ok.runs).toHaveLength(104);
    expect(ok.runs.every((row: any) => row.ok)).toBe(true);
  });

  it("#528 q treats LIKE wildcards literally", async () => {
    const percent = (await (await get(`until_iso=${until}&q=%25`)).json()) as any;
    expect(percent.runs).toHaveLength(0);
  });

  it("#528 bounds the search window with since_iso", async () => {
    const since = new Date(Date.parse(until) - 10 * 3600_000).toISOString();
    const page = (await (await get(`until_iso=${until}&since_iso=${since}&limit=200`)).json()) as any;
    expect(page.runs).toHaveLength(10);
    expect(page.since_iso).toBe(since);
  });

  it.each(["level=warn", "since_iso=broken", "since_iso=2026-11-01T00:30:00.000Z", "q=" + "x".repeat(65)])(
    "#528 rejects invalid search parameters: %s",
    async (query) => {
      expect((await get(query)).status).toBe(400);
    },
  );

  it("returns a truthful empty terminal page after the oldest run", async () => {
    const response = await get(`until_iso=${until}&before=2020-01-01T00:00:00.000Z`);
    expect(await response.json()).toMatchObject({ runs: [], has_more: false, next_before: null });
  });

  it("keeps database failures explicit without exposing internal SQL details", async () => {
    const response = await adminRequest(
      "/api/admin/rollup/status",
      {},
      {
        DB: {
          prepare: () => {
            throw new Error("private database path");
          },
        },
      },
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false, error: "rollup_status_unavailable" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
