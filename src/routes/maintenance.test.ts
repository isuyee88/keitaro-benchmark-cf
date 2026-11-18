import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "maintenance-test-secret-0123456789abcd";

describe("#67 maintenance delete-stats guards", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let token: string;
  const clickSpy = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    token = (await signJwt("admin", SECRET, Date.now(), { role: "administrator" })).token;
    clickSpy.mockReset();
  });
  afterEach(() => DB.close());

  const call = (path: string, method = "GET", body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: body ? JSON.stringify(body) : undefined,
      },
      { DB, ADMIN_JWT_SECRET: SECRET, CLICK_AE: { writeDataPoint: clickSpy } } as never,
    );

  const auditRows = async () => {
    const res = (await DB.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category = 'maintenance'").first()) as {
      n?: number;
    } | null;
    return Number(res?.n ?? 0);
  };

  it("reports AE cannot delete per-row and suggests backup", async () => {
    const res = await call("/api/admin/maintenance/limits");
    const body = (await res.json()) as { ae: { perRowDelete: boolean }; d1Clearable: string[] };
    expect(res.status).toBe(200);
    expect(body.ae.perRowDelete).toBe(false);
    expect(body.d1Clearable).toContain("click_stats_hourly");
  });

  it("refuses without the confirmation phrase", async () => {
    expect((await call("/api/admin/maintenance/delete-stats", "POST", { objects: ["rollup"] })).status).toBe(400);
  });

  it("returns AE boundary advisory and refuses to apply for AE-only scope", async () => {
    const before = await auditRows();
    const res = await call("/api/admin/maintenance/delete-stats", "POST", {
      objects: ["clicks", "conversions"],
      confirm: "DELETE",
      apply: true,
    });
    const body = (await res.json()) as { applied: boolean; advisory?: string };
    expect(res.status).toBe(200);
    expect(body.applied).toBe(false);
    expect(body.advisory).toBeTruthy();
    expect(await auditRows()).toBe(before + 1);
  });

  it("records audit and refuses D1 clear without apply:true", async () => {
    await DB.prepare(
      "INSERT INTO click_stats_hourly (hour_utc, clicks, uniques, updated_at) VALUES ('2026-11-01T00:00:00Z', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    ).run();
    const res = await call("/api/admin/maintenance/delete-stats", "POST", {
      objects: ["rollup"],
      confirm: "DELETE",
    });
    const body = (await res.json()) as { applied: boolean; note?: string };
    expect(body.applied).toBe(false);
    expect(body.note).toMatch(/apply:true/);
    const still = (await DB.prepare("SELECT COUNT(*) AS n FROM click_stats_hourly").first()) as { n?: number } | null;
    expect(Number(still?.n ?? 0)).toBe(1);
    expect(await auditRows()).toBe(1);
  });

  it("simulates test-tagged clicks via the shared AE writer without polluting normal rows", async () => {
    const res = await call("/api/admin/maintenance/simulate", "POST", { campaignId: "7", clicks: 3, tag: "qa" });
    const body = (await res.json()) as { simulated: number; marker: string; clickIds: string[] };
    expect(res.status).toBe(200);
    expect(body.simulated).toBe(3);
    expect(body.marker).toBe("sim");
    expect(body.clickIds).toHaveLength(3);
    expect(clickSpy).toHaveBeenCalledTimes(3);
    const points = clickSpy.mock.calls.map(([point]) => point) as Array<{
      indexes: string[];
      doubles: number[];
      blobs: string[];
    }>;
    for (const point of points) {
      expect(point.indexes[0]).toBe("7");
      expect(point.blobs.join(" ")).toContain("sim");
    }
  });
});
