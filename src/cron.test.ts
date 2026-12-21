import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  drainPostbackOutbox: vi.fn(),
  postbackResultsToLogs: vi.fn(),
  batchInsertAdminLogs: vi.fn(),
  runRollup: vi.fn(),
  runDomainChecks: vi.fn(),
  runDueMonitoringTasks: vi.fn(),
  drainFlowRuntimePublications: vi.fn(),
  repairRuntimeSnapshots: vi.fn(),
  runDailyReconciliation: vi.fn(),
  reconciliationToLogs: vi.fn(),
  isReconciliationDue: vi.fn(),
  reconcileCapacityCounters: vi.fn(),
  runIpDbUpdatesDue: vi.fn(),
  runFlowClickLedger: vi.fn(),
  backfillConversionDimensions: vi.fn(),
  auditRetentionDryRun: vi.fn(),
  purgeRetention: vi.fn(),
}));

vi.mock("./lib/postback-outbox", () => ({ drainPostbackOutbox: mocks.drainPostbackOutbox }));
vi.mock("./lib/admin-logs", () => ({
  postbackResultsToLogs: mocks.postbackResultsToLogs,
  batchInsertAdminLogs: mocks.batchInsertAdminLogs,
}));
vi.mock("./lib/rollup", () => ({
  recentCompleteHours: vi.fn(() => ["2026-11-07T23:00:00.000Z"]),
  failedRollupHours: vi.fn(async () => []),
  mergeRollupHours: vi.fn((recent: string[], failed: string[]) => [...new Set([...recent, ...failed])].sort()),
  runRollup: mocks.runRollup,
}));
vi.mock("./lib/domain-check", () => ({ runDomainChecks: mocks.runDomainChecks }));
vi.mock("./lib/monitoring", () => ({ runDueMonitoringTasks: mocks.runDueMonitoringTasks }));
vi.mock("./lib/flow-runtime-mutation", () => ({ drainFlowRuntimePublications: mocks.drainFlowRuntimePublications }));
vi.mock("./lib/runtime-snapshot-repair", () => ({ repairRuntimeSnapshots: mocks.repairRuntimeSnapshots }));
vi.mock("./lib/reconciliation", () => ({
  runDailyReconciliation: mocks.runDailyReconciliation,
  reconciliationToLogs: mocks.reconciliationToLogs,
  isReconciliationDue: mocks.isReconciliationDue,
}));
vi.mock("./lib/offer-capacity-count-reconcile", () => ({
  reconcileCapacityCounters: mocks.reconcileCapacityCounters,
}));
vi.mock("./lib/ip-dbs", () => ({ runIpDbUpdatesDue: mocks.runIpDbUpdatesDue }));
vi.mock("./lib/flow-click-ledger-schedule", () => ({ runFlowClickLedger: mocks.runFlowClickLedger }));
vi.mock("./lib/conversion-dimensions-backfill", () => ({
  backfillConversionDimensions: mocks.backfillConversionDimensions,
}));
vi.mock("./lib/retention", () => ({
  auditRetentionDryRun: mocks.auditRetentionDryRun,
  purgeRetention: mocks.purgeRetention,
}));

import { scheduled, queueHasLiveWork, batchQueueHasLiveWork } from "./cron";
import type { Env } from "./types";

describe("scheduled worker tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.drainPostbackOutbox.mockResolvedValue({ attempted: 0, delivered: 0, failed: 0, deferred: 0, results: [] });
    mocks.postbackResultsToLogs.mockReturnValue([]);
    mocks.runRollup.mockResolvedValue([]);
    mocks.runDomainChecks.mockResolvedValue({ total: 0, failed: 0, results: [] });
    mocks.runDueMonitoringTasks.mockResolvedValue({ attempted: 0, results: [] });
    mocks.drainFlowRuntimePublications.mockResolvedValue({ attempted: 0, published: 0 });
    mocks.repairRuntimeSnapshots.mockResolvedValue({
      kind: "offers",
      inspected: 0,
      repaired: 0,
      failed: 0,
      cursor: "",
      errors: [],
    });
    mocks.isReconciliationDue.mockReturnValue(false);
    mocks.reconcileCapacityCounters.mockResolvedValue({ offers: 0, updated: 0, unchanged: 0, reset: 0, pages: 0 });
    mocks.runIpDbUpdatesDue.mockResolvedValue(null);
    mocks.runFlowClickLedger.mockResolvedValue({ code: "ok" });
    mocks.backfillConversionDimensions.mockResolvedValue({ attempted: 0, updated: 0, missing: 0, retired: 0 });
    mocks.auditRetentionDryRun.mockResolvedValue({
      checkedAt: "2026-11-15T04:15:00.000Z",
      totalExpired: 0,
      tables: [
        {
          table: "admin_logs",
          dateColumn: "created_at",
          retentionDays: 30,
          cutoffISO: "2026-10-16T04:15:00.000Z",
          expiredCount: 0,
        },
      ],
    });
  });

  const minuteSeven = () =>
    scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") } as ScheduledController,
      { DB: {} } as Env,
      {} as ExecutionContext,
    );

  it("hourly tasks are isolated: a flow ledger failure does not skip rollup or domain checks (#663 C1)", async () => {
    mocks.runFlowClickLedger.mockRejectedValueOnce(new Error("boom"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await minuteSeven();
      expect(mocks.runRollup).toHaveBeenCalledOnce();
      expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
      expect(JSON.stringify(err.mock.calls)).toContain("flow-click-ledger-failed");
    } finally {
      err.mockRestore();
      log.mockRestore();
    }
  });

  it("hourly tasks are isolated: a rollup failure does not skip domain checks (#663 C1)", async () => {
    mocks.runRollup.mockRejectedValueOnce(new Error("boom"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await minuteSeven();
      expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
      expect(JSON.stringify(err.mock.calls)).toContain("rollup-failed");
    } finally {
      err.mockRestore();
      log.mockRestore();
    }
  });

  it("runs a bounded runtime repair page each minute without blocking hourly jobs on failure", async () => {
    const env = { DB: {} } as Env;
    mocks.repairRuntimeSnapshots.mockRejectedValueOnce(new Error("private repair payload"));
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await scheduled(
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") } as ScheduledController,
        env,
        {} as ExecutionContext,
      );
      expect(mocks.repairRuntimeSnapshots).toHaveBeenCalledWith(env, { limit: 10 });
      expect(mocks.runRollup).toHaveBeenCalledOnce();
      expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(expect.stringContaining("snapshot-repair-unavailable"));
      expect(JSON.stringify(log.mock.calls)).not.toContain("private repair payload");
    } finally {
      log.mockRestore();
    }
  });

  it("drains the durable postback outbox every minute", async () => {
    const env = { DB: {} } as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:08:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.drainPostbackOutbox).toHaveBeenCalledWith(
      env.DB,
      expect.objectContaining({ macroContextFallback: expect.any(Function) }),
    );
    expect(mocks.runDueMonitoringTasks).toHaveBeenCalledWith(env, { now: Date.parse("2026-11-08T00:08:00.000Z") });
    expect(mocks.drainFlowRuntimePublications).toHaveBeenCalledWith(env);
    expect(mocks.runRollup).not.toHaveBeenCalled();
    expect(mocks.runDomainChecks).not.toHaveBeenCalled();
  });

  it("isolates Monitoring and cache publication failures from the existing scheduled jobs", async () => {
    mocks.runDueMonitoringTasks.mockRejectedValueOnce(new Error("private diagnostic details"));
    mocks.drainFlowRuntimePublications.mockRejectedValueOnce(new Error("private diagnostic details"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await scheduled(
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") } as ScheduledController,
        { DB: {} } as Env,
        {} as ExecutionContext,
      );
      expect(mocks.runDueMonitoringTasks).toHaveBeenCalledOnce();
      expect(mocks.drainFlowRuntimePublications).toHaveBeenCalledOnce();
      expect(mocks.runRollup).toHaveBeenCalledOnce();
      expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain("private diagnostic details");
    } finally {
      log.mockRestore();
    }
  });

  it("writes per-delivery admin logs for scheduled retries", async () => {
    const env = { DB: {} } as Env;
    const result = {
      url: "https://partner.example/pb",
      method: "GET",
      status: 503,
      latency: 3,
      attempts: 2,
      conversionId: "conversion-1",
      entityType: "network_id",
      entityId: "network-4",
    };
    const logs = [{ category: "postback", entityType: "network_id", entityId: "network-4" }];
    mocks.drainPostbackOutbox.mockResolvedValueOnce({
      attempted: 1,
      delivered: 0,
      failed: 0,
      deferred: 1,
      results: [result],
    });
    mocks.postbackResultsToLogs.mockReturnValueOnce(logs);

    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:08:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.postbackResultsToLogs).toHaveBeenCalledWith([result]);
    expect(mocks.batchInsertAdminLogs).toHaveBeenCalledWith(env.DB, logs);
  });

  it("keeps rollup and domain checks on the existing UTC minute", async () => {
    const env = { DB: {} } as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.drainPostbackOutbox).toHaveBeenCalledOnce();
    expect(mocks.runRollup).toHaveBeenCalledOnce();
    expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
  });

  it("visits the permanent Flow ledger on minute seven through the existing Cron entry", async () => {
    const env = { DB: {}, ENVIRONMENT: "prod" } as unknown as Env;
    const nowMs = Date.parse("2026-11-08T00:05:00.000Z");
    await scheduled({ cron: "* * * * *", scheduledTime: nowMs } as ScheduledController, env, {} as ExecutionContext);
    // Cursor storage is covered by flow-click-ledger-schedule.test.ts; Cron only owns the call site.
    expect(mocks.runFlowClickLedger).toHaveBeenCalledWith(env, { nowMs });
    expect(mocks.runRollup).toHaveBeenCalledOnce();
  });

  it("runs the daily read-only reconciliation at the fixed UTC minute and lands an admin log", async () => {
    const env = { DB: { marker: "db" } } as unknown as Env;
    const report = {
      at: "2026-11-15T04:15:00.000Z",
      window: { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" },
      days: 1,
      pass: true,
      i1: { invariant: "conversions-vs-report", pass: true, diffBuckets: [] },
      i2: { invariant: "outbox-state-machine", pass: true, violations: [] },
      i3: { invariant: "ae-vs-rollup", pass: true, skipped: false, diffRatio: 0.01, threshold: 0.05 },
    };
    const log = [{ category: "cron", action: "reconciliation" }];
    mocks.isReconciliationDue.mockReturnValueOnce(true);
    mocks.runDailyReconciliation.mockResolvedValueOnce(report);
    mocks.reconciliationToLogs.mockReturnValueOnce(log);

    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-15T04:15:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.runDailyReconciliation).toHaveBeenCalledWith(env, { nowMs: Date.parse("2026-11-15T04:15:00.000Z") });
    expect(mocks.reconciliationToLogs).toHaveBeenCalledWith(report);
    expect(mocks.batchInsertAdminLogs).toHaveBeenCalledWith(env.DB, log);
    // 对账不写业务数据：只读纪律由 runDailyReconciliation 的 mock 契约承载
  });

  it("skips reconciliation outside the daily UTC minute", async () => {
    const env = { DB: {} } as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-15T04:16:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(mocks.runDailyReconciliation).not.toHaveBeenCalled();
    expect(mocks.batchInsertAdminLogs).not.toHaveBeenCalled();
  });

  it("isolates reconciliation failures from the rest of the cron chain", async () => {
    mocks.isReconciliationDue.mockReturnValueOnce(true);
    mocks.runDailyReconciliation.mockRejectedValueOnce(new Error("analytics unavailable"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await scheduled(
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-15T04:15:00.000Z") } as ScheduledController,
        { DB: {} } as Env,
        {} as ExecutionContext,
      );
      expect(log).toHaveBeenCalledWith(expect.stringContaining("reconciliation"));
      expect(JSON.stringify(log.mock.calls)).toContain("analytics unavailable");
      // 分钟 15 不触发 rollup（既有 UTC 分钟分工不受影响）
      expect(mocks.runRollup).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("runs the IP DB due-update check on minute 37 before the minute-7 gate returns", async () => {
    const env = { DB: {} } as Env;
    const nowMs = Date.parse("2026-11-25T03:37:00Z");
    await scheduled({ cron: "* * * * *", scheduledTime: nowMs } as ScheduledController, env, {} as ExecutionContext);

    expect(mocks.runIpDbUpdatesDue).toHaveBeenCalledWith(env, nowMs);
    // 03:37 不是分钟 7，IP DB 检查必须先于分钟-7 早退执行；rollup/domain 不触发。
    expect(mocks.runRollup).not.toHaveBeenCalled();
  });

  it("isolates IP DB update failures from the rest of the cron chain", async () => {
    mocks.runIpDbUpdatesDue.mockRejectedValueOnce(new Error("kv unavailable"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await scheduled(
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-25T03:05:00Z") } as ScheduledController,
        { DB: {} } as Env,
        {} as ExecutionContext,
      );
      expect(mocks.runIpDbUpdatesDue).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(expect.stringContaining("ipdb-update"));
      // 分钟 7 的既有任务不受 IP DB 失败影响。
      expect(mocks.runRollup).toHaveBeenCalledOnce();
      expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});

describe("queueHasLiveWork — #753-C3 轻量索引探测前置门控", () => {
  it("命中行 → true；空表（null/undefined）→ false", async () => {
    const hit = { prepare: () => ({ bind: () => ({ first: async () => ({ present: 1 }) }) }) };
    expect(await queueHasLiveWork(hit as any, "SELECT 1 ... LIMIT 1")).toBe(true);
    const none = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
    expect(await queueHasLiveWork(none as any, "SELECT 1 ... LIMIT 1")).toBe(false);
    const undef = { prepare: () => ({ bind: () => ({ first: async () => undefined }) }) };
    expect(await queueHasLiveWork(undef as any, "SELECT 1 ... LIMIT 1")).toBe(false);
  });

  it("绑定参数透传", async () => {
    const bind = vi.fn(() => ({ first: async () => ({ present: 1 }) }));
    const db = { prepare: () => ({ bind }) };
    await queueHasLiveWork(db as any, "SELECT 1 FROM t WHERE x >= ? LIMIT 1", "2026-11-01T00:00:00.000Z");
    expect(bind).toHaveBeenCalledWith("2026-11-01T00:00:00.000Z");
  });

  it("DB 缺失 / prepare 缺失 / 探测抛错 → fail-open true（仍执行主任务）", async () => {
    expect(await queueHasLiveWork(undefined as any, "SELECT 1")).toBe(true);
    expect(await queueHasLiveWork({} as any, "SELECT 1")).toBe(true);
    const boom = {
      prepare: () => ({
        bind: () => {
          throw new Error("probe down");
        },
      }),
    };
    expect(await queueHasLiveWork(boom as any, "SELECT 1")).toBe(true);
  });

  it("队列为空时跳过所有 drain/monitoring/publication，并在非 5 分钟槽跳过低优先级任务 (#682 E2)", async () => {
    const emptyDb = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
    const env = { DB: emptyDb, ENVIRONMENT: "test" } as unknown as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(mocks.drainPostbackOutbox).not.toHaveBeenCalled();
    expect(mocks.runDueMonitoringTasks).not.toHaveBeenCalled();
    expect(mocks.drainFlowRuntimePublications).not.toHaveBeenCalled();
    expect(mocks.repairRuntimeSnapshots).not.toHaveBeenCalled();
    expect(mocks.runIpDbUpdatesDue).not.toHaveBeenCalled();
    expect(mocks.runRollup).not.toHaveBeenCalled();
    expect(mocks.runDomainChecks).not.toHaveBeenCalled();
  });

  it("整 5 分钟槽执行 runIpDbUpdatesDue，空闲时跳过 repairRuntimeSnapshots；整点槽执行 repairRuntimeSnapshots", async () => {
    const emptyDb = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
    const env = { DB: emptyDb, ENVIRONMENT: "test" } as unknown as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(mocks.repairRuntimeSnapshots).not.toHaveBeenCalled();
    expect(mocks.runIpDbUpdatesDue).toHaveBeenCalledOnce();

    vi.clearAllMocks();
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T01:00:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(mocks.repairRuntimeSnapshots).toHaveBeenCalledOnce();
    expect(mocks.runIpDbUpdatesDue).toHaveBeenCalledOnce();
  });

  it("每 5 分钟槽（如 UTC 00:10）评估启用告警规则而不受分钟 5/7 小时门控阻塞 (#1196 P1-y)", async () => {
    const preparedSqls: string[] = [];
    const db = {
      prepare: (sql: string) => {
        preparedSqls.push(sql);
        return {
          bind: () => ({
            first: async () => null,
          }),
        };
      },
    };
    const env = { DB: db, ENVIRONMENT: "test" } as unknown as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:10:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(preparedSqls.some((s) => s.includes("alarm_rules"))).toBe(true);
    expect(mocks.runRollup).not.toHaveBeenCalled();
  });

  it("非 5 分钟槽（如 UTC 00:07）不触发告警评估与小时级 rollup/domain-check (#1746 C1-9)", async () => {
    const preparedSqls: string[] = [];
    const db = {
      prepare: (sql: string) => {
        preparedSqls.push(sql);
        return {
          bind: () => ({
            first: async () => null,
          }),
        };
      },
    };
    const env = { DB: db, ENVIRONMENT: "test" } as unknown as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(preparedSqls.some((s) => s.includes("alarm_rules"))).toBe(false);
    expect(mocks.runRollup).not.toHaveBeenCalled();
  });

  it("队列有活时仍执行 drain", async () => {
    const db = {
      prepare: (sql: string) => ({
        bind: () => ({
          first: async () => (sql.includes("postback_outbox") && sql.includes("'pending'") ? { present: 1 } : null),
        }),
      }),
    };
    const env = { DB: db, ENVIRONMENT: "test" } as unknown as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:05:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(mocks.drainPostbackOutbox).toHaveBeenCalledOnce();
  });

  it("BACKFILL_CONVERSION_INTERVAL_MIN=0 跳过，默认 5 分钟槽门控 backfillConversionDimensions", async () => {
    const emptyDb = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
    const envBase = { DB: emptyDb, ANALYTICS_SQL: {}, ENVIRONMENT: "test" } as unknown as Env;

    // 非 5 分钟槽（UTC 00:07）默认间隔 5 分钟 → 跳过
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
      envBase,
      {} as ExecutionContext,
    );
    expect(mocks.backfillConversionDimensions).not.toHaveBeenCalled();

    // 5 分钟槽（UTC 00:10）→ 执行
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:10:00.000Z") } as ScheduledController,
      envBase,
      {} as ExecutionContext,
    );
    expect(mocks.backfillConversionDimensions).toHaveBeenCalledTimes(1);

    // 显式关闭（0）→ 即使在 5 分钟槽也跳过
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:10:00.000Z") } as ScheduledController,
      { ...envBase, BACKFILL_CONVERSION_INTERVAL_MIN: "0" } as unknown as Env,
      {} as ExecutionContext,
    );
    expect(mocks.backfillConversionDimensions).toHaveBeenCalledTimes(1);
  });

  it("每日 UTC 04:15 reconciliationDue 槽调用 auditRetentionDryRun 并写入 admin_logs 与结构化日志", async () => {
    const env = { DB: { marker: "db" } } as unknown as Env;
    const report = {
      at: "2026-11-15T04:15:00.000Z",
      window: { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" },
      days: 1,
      pass: true,
      i1: { invariant: "conversions-vs-report", pass: true, diffBuckets: [] },
      i2: { invariant: "outbox-state-machine", pass: true, violations: [] },
      i3: { invariant: "ae-vs-rollup", pass: true, skipped: false, diffRatio: 0.01, threshold: 0.05 },
    };
    mocks.isReconciliationDue.mockReturnValueOnce(true);
    mocks.runDailyReconciliation.mockResolvedValueOnce(report);
    mocks.reconciliationToLogs.mockReturnValueOnce([]);
    mocks.auditRetentionDryRun.mockResolvedValueOnce({
      checkedAt: "2026-11-15T04:15:00.000Z",
      totalExpired: 12,
      tables: [
        {
          table: "admin_logs",
          dateColumn: "created_at",
          retentionDays: 30,
          cutoffISO: "2026-10-16T04:15:00.000Z",
          expiredCount: 12,
        },
      ],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await scheduled(
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-15T04:15:00.000Z") } as ScheduledController,
        env,
        {} as ExecutionContext,
      );
      expect(mocks.auditRetentionDryRun).toHaveBeenCalledWith(env.DB, {
        nowMs: Date.parse("2026-11-15T04:15:00.000Z"),
      });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"retention-dry-run"'));
      expect(mocks.batchInsertAdminLogs).toHaveBeenCalledWith(env.DB, [
        expect.objectContaining({
          category: "cron",
          action: "retention_dry_run",
        }),
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("cron 槽绝不自动执行 retention purge（即使 RETENTION_PURGE_MODE=apply）", async () => {
    const env = { DB: { marker: "db" }, RETENTION_PURGE_MODE: "apply" } as unknown as Env;
    mocks.isReconciliationDue.mockReturnValueOnce(true);
    mocks.runDailyReconciliation.mockResolvedValueOnce({
      at: "2026-11-15T04:15:00.000Z",
      window: { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" },
      days: 1,
      pass: true,
      i1: { invariant: "conversions-vs-report", pass: true, diffBuckets: [] },
      i2: { invariant: "outbox-state-machine", pass: true, violations: [] },
      i3: { invariant: "ae-vs-rollup", pass: true, skipped: false, diffRatio: 0, threshold: 0.05 },
    });
    mocks.reconciliationToLogs.mockReturnValueOnce([]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await scheduled(
        { cron: "*/5 * * * *", scheduledTime: Date.parse("2026-11-15T04:15:00.000Z") } as ScheduledController,
        env,
        {} as ExecutionContext,
      );
      // 每日槽只做只读审计；物理删除必须由管理员带 approvalRef + confirm:"PURGE" 显式触发。
      expect(mocks.auditRetentionDryRun).toHaveBeenCalledOnce();
      expect(mocks.purgeRetention).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("batchQueueHasLiveWork：支持 db.batch 单次合并探测，异常时 fail-open 全返 true", async () => {
    const batch = vi.fn(async (_stmts: unknown[]) => [
      { results: [{ 1: 1 }] },
      { results: [] },
      { results: [{ 1: 1 }] },
    ]);
    const db = { prepare: vi.fn((sql: string) => ({ sql })), batch };
    const res = await batchQueueHasLiveWork(db as any, ["SELECT 1 FROM a", "SELECT 1 FROM b", "SELECT 1 FROM c"]);
    expect(batch).toHaveBeenCalledOnce();
    expect(res).toEqual([true, false, true]);

    const failingDb = {
      prepare: vi.fn((sql: string) => ({ sql })),
      batch: vi.fn(async () => {
        throw new Error("d1 batch down");
      }),
    };
    expect(await batchQueueHasLiveWork(failingDb as any, ["SELECT 1 FROM a", "SELECT 1 FROM b"])).toEqual([true, true]);
  });
});
