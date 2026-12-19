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

  const call = (
    path: string,
    method = "GET",
    body?: unknown,
    bearer = adminToken,
    extraEnv: Record<string, unknown> = {},
  ) =>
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
      { DB, ADMIN_JWT_SECRET: SECRET, CLICK_AE: { writeDataPoint: clickSpy }, ...extraEnv } as never,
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
      retentionPurge: { endpoint: string; defaultMode: string; effectiveMode: string; dryRunDefault: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.ae.perRowDelete).toBe(false);
    expect(body.d1Clearable).toEqual([]);
    expect(typeof body.backupHint).toBe("string");
    expect(typeof body.adivce).toBe("string");
    expect(body.adivce).not.toMatch(/can be cleared/);
    // #1185：保留清理是独立受控通道，默认 off；不改变 delete-stats 404 / d1Clearable=[] 边界。
    expect(body.retentionPurge).toMatchObject({
      endpoint: "POST /api/admin/maintenance/retention/purge",
      defaultMode: "off",
      effectiveMode: "off",
      dryRunDefault: true,
    });
  });

  const seedExpiredAdminLog = async () => {
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const fresh = new Date(Date.now() - 2 * 86_400_000).toISOString();
    await DB.prepare(
      "INSERT INTO admin_logs (category, action, created_at) VALUES ('postback','deliver',?),('postback','deliver',?)",
    )
      .bind(old, fresh)
      .run();
  };
  const retentionRunsCount = async () =>
    Number(
      (
        (await DB.prepare("SELECT COUNT(*) AS n FROM retention_runs").first()) as {
          n?: number;
        } | null
      )?.n ?? 0,
    );
  const postbackLogsCount = async () =>
    Number(
      (
        (await DB.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='postback'").first()) as {
          n?: number;
        } | null
      )?.n ?? 0,
    );

  it("retention purge：默认 off 时 POST 返回 403 purge_disabled，零删除零审计", async () => {
    await seedExpiredAdminLog();
    const logsBefore = await adminLogsCount();
    const res = await call("/api/admin/maintenance/retention/purge", "POST", {
      mode: "apply",
      approvalRef: "CHG-1185-001",
      confirm: "PURGE",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, status: 403, code: "purge_disabled" });
    expect(await postbackLogsCount()).toBe(2);
    expect(await adminLogsCount()).toBe(logsBefore);
    expect(await retentionRunsCount()).toBe(0);
  });

  it("retention purge：仅 administrator 可触发（维护写成员 403、只读成员 403、无身份 401）", async () => {
    await seedExpiredAdminLog();
    const env = { RETENTION_PURGE_MODE: "apply" };
    const body = { mode: "apply", approvalRef: "CHG-1185-002", confirm: "PURGE" };
    expect((await call("/api/admin/maintenance/retention/purge", "POST", body, memberWriteToken, env)).status).toBe(
      403,
    );
    expect((await call("/api/admin/maintenance/retention/purge", "POST", body, memberReadToken, env)).status).toBe(403);
    const noRoleToken = (await signJwt("legacy", SECRET)).token;
    expect((await call("/api/admin/maintenance/retention/purge", "POST", body, noRoleToken, env)).status).toBe(403);
    expect((await call("/api/admin/maintenance/retention/purge", "POST", body, "", env)).status).toBe(401);
    // 成员请求不得删除数据或落审计。
    expect(await postbackLogsCount()).toBe(2);
    expect(await retentionRunsCount()).toBe(0);
  });

  it("retention purge：env=dry_run 时默认 dry-run 返回计数零删除；apply 被 403 拒绝", async () => {
    await seedExpiredAdminLog();
    const env = { RETENTION_PURGE_MODE: "dry_run" };
    const dry = await call("/api/admin/maintenance/retention/purge", "POST", {}, adminToken, env);
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as {
      ok: boolean;
      mode: string;
      applied: boolean;
      totalDeleted: number;
      tables: Array<{ table: string; estimatedExpired: number }>;
      auditPersisted: boolean;
    };
    expect(dryBody).toMatchObject({
      ok: true,
      mode: "dry_run",
      applied: false,
      totalDeleted: 0,
      auditPersisted: false,
    });
    expect(dryBody.tables.find((t) => t.table === "admin_logs")?.estimatedExpired).toBe(1);
    expect(await retentionRunsCount()).toBe(0);
    expect(await postbackLogsCount()).toBe(2);

    const apply = await call(
      "/api/admin/maintenance/retention/purge",
      "POST",
      { mode: "apply", approvalRef: "CHG-1185-003", confirm: "PURGE" },
      adminToken,
      env,
    );
    expect(apply.status).toBe(403);
    expect(await apply.json()).toMatchObject({ ok: false, code: "purge_disabled" });
    expect(await postbackLogsCount()).toBe(2);
  });

  it("retention purge：env=apply 缺 approvalRef / confirm 返回 400 且零删除", async () => {
    await seedExpiredAdminLog();
    const env = { RETENTION_PURGE_MODE: "apply" };
    const missingApproval = await call(
      "/api/admin/maintenance/retention/purge",
      "POST",
      { mode: "apply", confirm: "PURGE" },
      adminToken,
      env,
    );
    expect(missingApproval.status).toBe(400);
    expect(await missingApproval.json()).toMatchObject({ ok: false, code: "approval_required" });
    const wrongConfirm = await call(
      "/api/admin/maintenance/retention/purge",
      "POST",
      { mode: "apply", approvalRef: "CHG-1185-004", confirm: "DELETE" },
      adminToken,
      env,
    );
    expect(wrongConfirm.status).toBe(400);
    expect(await wrongConfirm.json()).toMatchObject({ ok: false, code: "confirm_required" });
    const badTable = await call(
      "/api/admin/maintenance/retention/purge",
      "POST",
      { mode: "apply", approvalRef: "CHG-1185-004", confirm: "PURGE", tables: ["conversions"] },
      adminToken,
      env,
    );
    expect(badTable.status).toBe(400);
    expect(await badTable.json()).toMatchObject({ ok: false, code: "invalid_table" });
    expect(await DB.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='postback'").first()).toEqual({
      n: 2,
    });
    expect(await retentionRunsCount()).toBe(0);
  });

  it("retention purge：env=apply + approvalRef + confirm 执行受控删除并落 retention_runs 与 admin_logs 审计", async () => {
    await seedExpiredAdminLog();
    const env = { RETENTION_PURGE_MODE: "apply" };
    const res = await call(
      "/api/admin/maintenance/retention/purge",
      "POST",
      { mode: "apply", approvalRef: "CHG-1185-ROUTE", confirm: "PURGE", tables: ["admin_logs"] },
      adminToken,
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      applied: boolean;
      totalDeleted: number;
      complete: boolean;
      auditPersisted: boolean;
      approvalRef: string;
    };
    expect(body).toMatchObject({
      ok: true,
      applied: true,
      totalDeleted: 1,
      complete: true,
      auditPersisted: true,
      approvalRef: "CHG-1185-ROUTE",
    });
    // 过期行已删；未过期行 + 本次审计行保留。
    expect(await postbackLogsCount()).toBe(1);
    expect(
      await DB.prepare(
        "SELECT COUNT(*) AS n FROM admin_logs WHERE category='maintenance' AND action='retention_purge'",
      ).first(),
    ).toEqual({ n: 1 });
    const run = (await DB.prepare(
      "SELECT mode, status, approval_ref, requested_by, total_deleted FROM retention_runs",
    ).first()) as Record<string, unknown>;
    expect(run).toMatchObject({
      mode: "purge",
      status: "completed",
      approval_ref: "CHG-1185-ROUTE",
      requested_by: "admin",
      total_deleted: 1,
    });
    expect(clickSpy).not.toHaveBeenCalled();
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

  it("deprecated simulate：旧假写入端点已移除（JSON 404 + 零 AE 写，模拟走 /api/admin/simulate）", async () => {
    const res = await call("/api/admin/maintenance/simulate", "POST", { campaignId: "7", clicks: 3, tag: "qa" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, status: 404 });
    expect(clickSpy).not.toHaveBeenCalled();
  });
});
