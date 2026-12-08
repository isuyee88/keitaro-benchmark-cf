// admin-rollup.test.ts —— 汇总运维端点：鉴权、参数边界、状态查询。
import { describe, it, expect, vi, beforeAll } from "vitest";

import { app } from "../app";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { signJwt } from "../lib/jwt";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

describe("POST /api/admin/rollup", () => {
  it("匿名 → 401", async () => {
    const r = await app.request("/api/admin/rollup?hours=1", { method: "POST" }, { ADMIN_JWT_SECRET: SECRET } as any);
    expect(r.status).toBe(401);
  });

  it("hours 非法 / from_iso 非整点 → 400", async () => {
    const db = await createTestD1();
    const env = { ADMIN_JWT_SECRET: SECRET, DB: db, ANALYTICS_SQL: { query: vi.fn() } } as any;
    expect((await app.request("/api/admin/rollup?hours=0", { method: "POST", ...AUTH }, env)).status).toBe(400);
    expect((await app.request("/api/admin/rollup?hours=25", { method: "POST", ...AUTH }, env)).status).toBe(400);
    expect(
      (
        await app.request(
          "/api/admin/rollup?hours=1&from_iso=2026-11-04T05:30:00.000Z",
          { method: "POST", ...AUTH },
          env,
        )
      ).status,
    ).toBe(400);
  });

  it("按 from_iso 汇总指定小时 → 200 + rows", async () => {
    const db = await createTestD1();
    const query = vi.fn().mockResolvedValue({
      data: [
        {
          campaignId: "c",
          offerId: "o",
          flowId: "",
          landingId: "",
          sourceId: "",
          subId: "",
          country: "US",
          device: "desktop",
          os: "windows",
          browser: "chrome",
          clicks: "2",
          uniques: "1",
        },
      ],
    });
    const env = { ADMIN_JWT_SECRET: SECRET, DB: db, ANALYTICS_SQL: { query } } as any;
    const r = await app.request(
      "/api/admin/rollup?hours=1&from_iso=2026-11-04T05:00:00.000Z",
      { method: "POST", ...AUTH },
      env,
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body).toMatchObject({ ok: true, rows: 1, failed: 0 });
    expect(body.hours).toEqual(["2026-11-04T05:00:00.000Z"]);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET status → 最近运行记录", async () => {
    const db = await createTestD1();
    await db
      .prepare("INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at) VALUES (?, 3, 1, NULL, ?)")
      .bind("2026-11-04T05:00:00.000Z", "2026-11-04T06:07:00.000Z")
      .run();
    const env = { ADMIN_JWT_SECRET: SECRET, DB: db, ANALYTICS_SQL: { query: vi.fn() } } as any;
    const r = await app.request("/api/admin/rollup/status", AUTH, env);
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.ok).toBe(true);
    expect(body.runs[0]).toMatchObject({ hour: "2026-11-04T05:00:00.000Z", rows: 3, ok: true, error: null });
  });

  it("GET /api/admin/rollup/freshness computes watermark lag against ROLLUP_FRESHNESS_SLO_HOURS", async () => {
    const db = await createTestD1();
    const { computeRollupFreshness } = await import("./admin-rollup");
    const nowMs = Date.parse("2026-12-08T10:15:00.000Z");
    expect(computeRollupFreshness(null, 3, nowMs)).toMatchObject({ status: "stale", lagHours: null, sloHours: 3 });
    expect(
      computeRollupFreshness(
        { hour_utc: "2026-12-08T08:00:00.000Z", updated_at: "2026-12-08T09:07:00.000Z" },
        3,
        nowMs,
      ),
    ).toMatchObject({ status: "fresh", lagHours: 1 });
    expect(
      computeRollupFreshness(
        { hour_utc: "2026-12-08T04:00:00.000Z", updated_at: "2026-12-08T05:07:00.000Z" },
        3,
        nowMs,
      ),
    ).toMatchObject({ status: "stale", lagHours: 5 });

    const r = await app.request("/api/admin/rollup/freshness", AUTH, { ADMIN_JWT_SECRET: SECRET, DB: db } as any);
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.status).toBe("stale");
  });
});
