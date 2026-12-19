// retention-purge.test.ts —— #1185 D5/D12 受控保留期物理清理：默认 off 门禁、dry-run、批处理上限、
// 审计（retention_runs + admin_logs）、allowlist 与 WITHOUT ROWID 删除。全部走真实 SQLite（createTestD1）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRetentionDeleteSql, purgeRetention, RetentionPurgeError } from "./retention-purge";
import { DEFAULT_RETENTION_DAYS, retentionPurgeModeFromEnv } from "./retention";
import { createTestD1 } from "./testing/sqlite-d1";

const NOW_MS = Date.parse("2026-12-03T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW_MS - days * 86_400_000).toISOString();

describe("#1185 controlled retention purge", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
  });
  afterEach(() => db.close());

  const count = async (table: string, where = "", ...params: unknown[]): Promise<number> => {
    const sql = `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`;
    const row = (await db
      .prepare(sql)
      .bind(...params)
      .first()) as { n?: number } | null;
    return Number(row?.n ?? 0);
  };

  const seedExpired = async () => {
    // conversion_status_history.conversion_row_id 外键指向 conversions；先落一行（id=1）。
    await db
      .prepare(
        "INSERT INTO conversions (conversion_id, click_id, campaign_id, status, status_raw, created_at) VALUES ('cv-1', 'click-1', '1', 'approved', 'sale', ?)",
      )
      .bind(daysAgo(5))
      .run();
    await db
      .prepare(
        "INSERT INTO admin_logs (category, action, created_at) VALUES ('postback', 'deliver', ?), ('postback', 'deliver', ?)",
      )
      .bind(daysAgo(DEFAULT_RETENTION_DAYS.admin_logs + 10), daysAgo(5))
      .run();
    await db
      .prepare(
        "INSERT INTO conversion_click_context (campaign_id, click_id, schema_version, captured_at, expires_at, payload_hash, network_json, client_json, dimensions_json, sub_ids_json, raw_cf_status) VALUES ('1', 'c-old', 1, ?, ?, 'h1', '{}', '{}', '{}', '[]', 'captured'), ('1', 'c-new', 1, ?, ?, 'h2', '{}', '{}', '{}', '[]', 'captured')",
      )
      .bind(
        daysAgo(DEFAULT_RETENTION_DAYS.conversion_click_context + 5),
        NOW_MS + 86_400_000,
        daysAgo(5),
        NOW_MS + 86_400_000,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO conversion_status_history (conversion_row_id, to_status, to_conversion_type, to_status_raw, source, observed_at) VALUES (1, 'approved', 'sale', 'sale', 'postback', ?), (1, 'approved', 'sale', 'sale', 'postback', ?)",
      )
      .bind(daysAgo(DEFAULT_RETENTION_DAYS.conversion_status_history + 5), daysAgo(5))
      .run();
    await db
      .prepare(
        "INSERT INTO click_stats_hourly (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at) VALUES (?, '1', '', '', '', '', '', '', '', '', '', 10, 5, ?), (?, '1', '', '', '', '', '', '', '', '', '', 20, 10, ?)",
      )
      .bind(daysAgo(DEFAULT_RETENTION_DAYS.click_stats_hourly + 5), daysAgo(1), daysAgo(5), daysAgo(1))
      .run();
  };

  const applyOpts = (extra: Record<string, unknown> = {}) => ({
    nowMs: NOW_MS,
    mode: "apply" as const,
    approvalRef: "CHG-1185-001",
    confirm: "PURGE",
    env: { RETENTION_PURGE_MODE: "apply" },
    requestedBy: "admin",
    runId: "run-apply-1",
    ...extra,
  });

  it("默认 RETENTION_PURGE_MODE=off：拒绝 dry-run 与 apply，零删除零审计", async () => {
    await seedExpired();
    for (const mode of ["dry_run", "apply"] as const) {
      await expect(
        purgeRetention(db, {
          nowMs: NOW_MS,
          mode,
          approvalRef: "CHG-1",
          confirm: "PURGE",
          runId: "should-not-exist",
        }),
      ).rejects.toMatchObject({ name: "RetentionPurgeError", code: "purge_disabled" });
    }
    expect(await count("admin_logs")).toBe(2);
    expect(await count("conversion_click_context")).toBe(2);
    expect(await count("conversion_status_history")).toBe(2);
    expect(await count("click_stats_hourly")).toBe(2);
    expect(await count("retention_runs")).toBe(0);
  });

  it("env 非法值 fail-closed 为 off；合法值按白名单解析", () => {
    expect(retentionPurgeModeFromEnv(undefined)).toBe("off");
    expect(retentionPurgeModeFromEnv({})).toBe("off");
    expect(retentionPurgeModeFromEnv({ RETENTION_PURGE_MODE: "APPLY " })).toBe("apply");
    expect(retentionPurgeModeFromEnv({ RETENTION_PURGE_MODE: "dry_run" })).toBe("dry_run");
    expect(retentionPurgeModeFromEnv({ RETENTION_PURGE_MODE: "enabled" })).toBe("off");
    expect(retentionPurgeModeFromEnv({ RETENTION_PURGE_MODE: "true" })).toBe("off");
  });

  it("env=dry_run：默认 dry-run 只返回过期计数，零删除零审计写入", async () => {
    await seedExpired();
    const report = await purgeRetention(db, { nowMs: NOW_MS, env: { RETENTION_PURGE_MODE: "dry_run" } });
    expect(report.mode).toBe("dry_run");
    expect(report.applied).toBe(false);
    expect(report.complete).toBe(true);
    expect(report.runId).toBeNull();
    expect(report.totalDeleted).toBe(0);
    expect(report.auditPersisted).toBe(false);
    expect(report.tables.map((t) => [t.table, t.estimatedExpired, t.deleted])).toEqual([
      ["admin_logs", 1, 0],
      ["conversion_click_context", 1, 0],
      ["conversion_status_history", 1, 0],
      ["click_stats_hourly", 1, 0],
    ]);
    expect(await count("admin_logs")).toBe(2);
    expect(await count("retention_runs")).toBe(0);
  });

  it("env=dry_run 时 apply 被拒（即使带齐 approvalRef/confirm）", async () => {
    await seedExpired();
    await expect(purgeRetention(db, applyOpts({ env: { RETENTION_PURGE_MODE: "dry_run" } }))).rejects.toMatchObject({
      code: "purge_disabled",
    });
    expect(await count("admin_logs")).toBe(2);
    expect(await count("retention_runs")).toBe(0);
  });

  it("apply 缺 approvalRef / confirm 不匹配 / 非法 mode 均拒绝且零删除", async () => {
    await seedExpired();
    await expect(purgeRetention(db, applyOpts({ approvalRef: "   " }))).rejects.toMatchObject({
      code: "approval_required",
    });
    await expect(purgeRetention(db, applyOpts({ confirm: "DELETE" }))).rejects.toMatchObject({
      code: "confirm_required",
    });
    await expect(purgeRetention(db, applyOpts({ mode: "purge" as never }))).rejects.toMatchObject({
      code: "invalid_mode",
    });
    await expect(purgeRetention(db, applyOpts({ approvalRef: "x".repeat(201) }))).rejects.toMatchObject({
      code: "invalid_option",
    });
    expect(await count("admin_logs")).toBe(2);
    expect(await count("retention_runs")).toBe(0);
  });

  it("allowlist 拒绝非白名单表（含注入字符串），不写任何数据", async () => {
    await seedExpired();
    for (const tables of [["conversions"], ["admin_logs; DROP TABLE conversions"], []]) {
      await expect(purgeRetention(db, applyOpts({ tables }))).rejects.toMatchObject({ code: "invalid_table" });
    }
    expect(await count("admin_logs")).toBe(2);
    expect(await count("retention_runs")).toBe(0);
    expect(buildRetentionDeleteSql("click_stats_hourly")).not.toContain("rowid");
    expect(buildRetentionDeleteSql("click_stats_hourly")).toMatch(/LIMIT \?\)$/);
    expect(buildRetentionDeleteSql("admin_logs")).toContain("WHERE rowid IN");
    expect(buildRetentionDeleteSql("admin_logs")).toMatch(/created_at < \? LIMIT \?/);
  });

  it("apply：按各表 cutoff 分批删除过期行（含 WITHOUT ROWID 表），保留未过期行并落双向审计", async () => {
    await seedExpired();
    const report = await purgeRetention(db, applyOpts());
    expect(report.ok).toBe(true);
    expect(report.mode).toBe("purge");
    expect(report.applied).toBe(true);
    expect(report.complete).toBe(true);
    expect(report.truncated).toBe(false);
    expect(report.runId).toBe("run-apply-1");
    expect(report.approvalRef).toBe("CHG-1185-001");
    expect(report.totalDeleted).toBe(4);
    expect(report.auditPersisted).toBe(true);
    expect(report.adminLogPersisted).toBe(true);
    expect(report.tables.map((t) => [t.table, t.deleted, t.batches, t.truncated])).toEqual([
      ["admin_logs", 1, 1, false],
      ["conversion_click_context", 1, 1, false],
      ["conversion_status_history", 1, 1, false],
      ["click_stats_hourly", 1, 1, false],
    ]);
    // 过期行已删；未过期行保留（admin_logs 另含本次审计行）。
    expect(await count("admin_logs", "category = 'postback'")).toBe(1);
    expect(await count("conversion_click_context")).toBe(1);
    expect(await count("conversion_status_history")).toBe(1);
    expect(await count("click_stats_hourly")).toBe(1);
    // 主审计：retention_runs 完成行。
    const run = (await db
      .prepare("SELECT * FROM retention_runs WHERE run_id = ?")
      .bind("run-apply-1")
      .first()) as Record<string, unknown>;
    expect(run).toMatchObject({
      mode: "purge",
      status: "completed",
      trigger_source: "api",
      requested_by: "admin",
      approval_ref: "CHG-1185-001",
      total_deleted: 4,
      truncated: 0,
    });
    expect(JSON.parse(String(run.details_json)).tables).toHaveLength(4);
    // 次审计：admin_logs（在删除之后写入，不被本次清理自删；retention_runs 不在白名单内）。
    expect(
      await count(
        "admin_logs",
        "category = 'maintenance' AND action = 'retention_purge' AND entity_id = ?",
        "run-apply-1",
      ),
    ).toBe(1);
  });

  it("批次上限：单次请求最多 maxBatches 批，剩余到到期行 truncated=true 且可重复触发续删", async () => {
    await db
      .prepare(
        "INSERT INTO admin_logs (category, action, created_at) VALUES ('postback','deliver',?),('postback','deliver',?),('postback','deliver',?),('postback','deliver',?),('postback','deliver',?),('postback','deliver',?),('postback','deliver',?),('postback','deliver',?)",
      )
      .bind(...Array.from({ length: 7 }, () => daysAgo(DEFAULT_RETENTION_DAYS.admin_logs + 10)), daysAgo(5))
      .run();
    const first = await purgeRetention(
      db,
      applyOpts({ runId: "run-cap-1", tables: ["admin_logs"], batchSize: 2, maxBatches: 2 }),
    );
    expect(first.totalDeleted).toBe(4);
    expect(first.totalBatches).toBe(2);
    expect(first.truncated).toBe(true);
    expect(first.complete).toBe(false);
    expect(first.tables[0]).toMatchObject({ estimatedExpired: 7, deleted: 4, batches: 2, truncated: true });
    expect(first.tables[0].skippedReason).toBe("batch-cap");
    expect(await count("admin_logs", "category = 'postback'")).toBe(4);
    expect(
      await db
        .prepare("SELECT status, truncated, total_deleted FROM retention_runs WHERE run_id = ?")
        .bind("run-cap-1")
        .first(),
    ).toMatchObject({ status: "partial", truncated: 1, total_deleted: 4 });

    const second = await purgeRetention(
      db,
      applyOpts({ runId: "run-cap-2", tables: ["admin_logs"], batchSize: 2, maxBatches: 10 }),
    );
    expect(second.totalDeleted).toBe(3);
    expect(second.truncated).toBe(false);
    expect(second.complete).toBe(true);
    expect(await count("admin_logs", "category = 'postback'")).toBe(1);
    expect(
      await db.prepare("SELECT status FROM retention_runs WHERE run_id = ?").bind("run-cap-2").first(),
    ).toMatchObject({ status: "completed" });
  });

  it("tables 子集只清理选中表；保留天数覆盖 + 预算参数按上限收敛", async () => {
    await seedExpired();
    const report = await purgeRetention(
      db,
      applyOpts({
        runId: "run-subset",
        tables: ["admin_logs"],
        retentionDays: { admin_logs: 3 },
        batchSize: 99_999,
        maxBatches: 99_999,
        maxDurationMs: 1,
      }),
    );
    // admin_logs 两行都超过 3 天 → 全删；其他表不动。
    expect(report.tables).toHaveLength(1);
    expect(report.totalDeleted).toBe(2);
    expect(report.batchSize).toBe(500);
    expect(report.maxBatches).toBe(100);
    expect(report.maxDurationMs).toBe(100);
    expect(await count("admin_logs", "category = 'postback'")).toBe(0);
    expect(await count("conversion_click_context")).toBe(2);
    expect(await count("conversion_status_history")).toBe(2);
    expect(await count("click_stats_hourly")).toBe(2);
  });

  it("失败路径：删除阶段抛错时 retention_runs 记 failed 且保留已删计数", async () => {
    await seedExpired();
    // 在 click_stats_hourly 删除前制造失败：临时重命名表让第 4 张表 DELETE 抛错。
    const failingDb = { prepare: db.prepare };
    const original = db.prepare.bind(db);
    let deleteCalls = 0;
    failingDb.prepare = (sql: string) => {
      if (sql.startsWith("DELETE FROM click_stats_hourly")) {
        deleteCalls += 1;
        throw new Error("simulated delete failure");
      }
      return original(sql);
    };
    await expect(purgeRetention(failingDb as never, applyOpts({ runId: "run-fail" }))).rejects.toThrow(
      "simulated delete failure",
    );
    expect(deleteCalls).toBe(1);
    const run = (await db.prepare("SELECT * FROM retention_runs WHERE run_id = ?").bind("run-fail").first()) as Record<
      string,
      unknown
    >;
    expect(run).toMatchObject({ status: "failed", total_deleted: 3, batches: 3, truncated: 1 });
    expect(String(run.error)).toContain("simulated delete failure");
    // 前三张表已删除（不可回滚），第 4 张保留。
    expect(await count("click_stats_hourly")).toBe(2);
  });

  it("RetentionPurgeError 暴露稳定 code 供路由映射", () => {
    const err = new RetentionPurgeError("purge_disabled", "disabled");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("RetentionPurgeError");
    expect(err.code).toBe("purge_disabled");
  });
});
