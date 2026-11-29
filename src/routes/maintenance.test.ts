// maintenance.test.ts —— #67/#530 维护边界：/delete-stats 已下线（JSON 404 + 零资源写），
// /limits 只读且 d1Clearable 为空；simulate（旧测试写入器）正控保持。全走真实挂载 app.request。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "maintenance-test-secret-0123456789abcd";

describe("maintenance safety boundary（#530 删除边界修正）", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let adminToken: string;
  let memberReadToken: string;
  let memberWriteToken: string;
  const clickSpy = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    adminToken = (await signJwt("admin", SECRET, Date.now(), { role: "administrator" })).token;
    memberReadToken = (
      await signJwt("member", SECRET, Date.now(), { role: "member", permissions: { maintenance: ["read"] } })
    ).token;
    memberWriteToken = (
      await signJwt("member", SECRET, Date.now(), { role: "member", permissions: { maintenance: ["write"] } })
    ).token;
    clickSpy.mockReset();
  });
  afterEach(() => DB.close());

  const call = (path: string, method = "GET", body?: unknown, bearer = adminToken) =>
    app.request(
      path,
      {
        method,
        headers: {
          "content-type": "application/json",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
      { DB, ADMIN_JWT_SECRET: SECRET, CLICK_AE: { writeDataPoint: clickSpy } } as never,
    );

  const adminLogsCount = async () =>
    Number(
      (
        (await DB.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='maintenance'").first()) as {
          n?: number;
        } | null
      )?.n ?? 0,
    );
  const statsCount = async () =>
    Number(
      ((await DB.prepare("SELECT COUNT(*) AS n FROM click_stats_hourly").first()) as { n?: number } | null)?.n ?? 0,
    );
  const seedStatsRow = () =>
    DB.prepare(
      "INSERT INTO click_stats_hourly (hour_utc, clicks, uniques, updated_at) VALUES ('2026-11-01T00:00:00Z',1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    ).run();

  it("limits 保持字段形状且 d1Clearable 为空（删除功能禁用，不再宣称可清 D1）", async () => {
    const res = await call("/api/admin/maintenance/limits");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      ae: { perRowDelete: boolean };
      d1Clearable: string[];
      backupHint: string;
      adivce: string;
    };
    expect(body.ok).toBe(true);
    expect(body.ae.perRowDelete).toBe(false);
    expect(body.d1Clearable).toEqual([]);
    expect(typeof body.backupHint).toBe("string");
    expect(typeof body.adivce).toBe("string");
    expect(body.adivce).not.toMatch(/can be cleared/);
  });

  it("delete-stats：管理员旧格式请求经 API 兜底 JSON 404，零 D1/审计/AE 写", async () => {
    await seedStatsRow();
    const logsBefore = await adminLogsCount();
    const res = await call("/api/admin/maintenance/delete-stats", "POST", {
      objects: ["rollup"],
      confirm: "DELETE",
      apply: true,
      from: "2026-01-01",
      to: "2026-12-31",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, status: 404 });
    expect(await statsCount()).toBe(1);
    expect(await adminLogsCount()).toBe(logsBefore);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it("delete-stats：维护写成员亦 JSON 404 且零资源写", async () => {
    await seedStatsRow();
    const logsBefore = await adminLogsCount();
    const res = await call(
      "/api/admin/maintenance/delete-stats",
      "POST",
      { objects: ["rollup"], confirm: "DELETE", apply: true },
      memberWriteToken,
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, status: 404 });
    expect(await statsCount()).toBe(1);
    expect(await adminLogsCount()).toBe(logsBefore);
  });

  it("delete-stats：仅维护读权限成员 403，无身份 401（守卫先于兜底）", async () => {
    expect(
      (await call("/api/admin/maintenance/delete-stats", "POST", { objects: ["rollup"] }, memberReadToken)).status,
    ).toBe(403);
    expect((await call("/api/admin/maintenance/delete-stats", "POST", { objects: ["rollup"] }, "")).status).toBe(401);
  });

  it("limits：维护只读成员 200，无身份 401", async () => {
    expect((await call("/api/admin/maintenance/limits", "GET", undefined, memberReadToken)).status).toBe(200);
    expect((await call("/api/admin/maintenance/limits", "GET", undefined, "")).status).toBe(401);
  });

  it("simulate 正控：旧维护模拟端点仍经共享 AE 写入器产生 test-tagged 点击", async () => {
    const res = await call("/api/admin/maintenance/simulate", "POST", { campaignId: "7", clicks: 3, tag: "qa" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { simulated: number; marker: string; clickIds: string[] };
    expect(body.simulated).toBe(3);
    expect(body.marker).toBe("sim");
    expect(body.clickIds).toHaveLength(3);
    expect(clickSpy).toHaveBeenCalledTimes(3);
    for (const [point] of clickSpy.mock.calls) {
      const p = point as { indexes: string[]; blobs: string[] };
      expect(p.indexes[0]).toBe("7");
      expect(p.blobs.join(" ")).toContain("sim");
    }
  });
});
