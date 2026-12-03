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

import { scheduled } from "./cron";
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
  });

  const minuteSeven = () =>
    scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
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
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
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

    expect(mocks.drainPostbackOutbox).toHaveBeenCalledWith(env.DB);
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
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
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
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.drainPostbackOutbox).toHaveBeenCalledOnce();
    expect(mocks.runRollup).toHaveBeenCalledOnce();
    expect(mocks.runDomainChecks).toHaveBeenCalledOnce();
  });

  it("visits the permanent Flow ledger on minute seven through the existing Cron entry", async () => {
    const env = { DB: {}, ENVIRONMENT: "prod" } as unknown as Env;
    const nowMs = Date.parse("2026-11-08T00:07:00.000Z");
    await scheduled({ cron: "* * * * *", scheduledTime: nowMs } as ScheduledController, env, {} as ExecutionContext);
    // Cursor storage is covered by flow-click-ledger-schedule.test.ts; Cron only owns the call site.
    expect(mocks.runFlowClickLedger).toHaveBeenCalledWith(env, { nowMs });
    expect(mocks.runRollup).toHaveBeenCalledOnce();
  });

  it("runs the daily read-only reconciliation at the fixed UTC minute and lands an admin log", async () => {
    const env = { DB: { marker: "db" } } as unknown as Env;
    const report = {
      at: "2026-11-15T04:17:00.000Z",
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
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-15T04:17:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.runDailyReconciliation).toHaveBeenCalledWith(env, { nowMs: Date.parse("2026-11-15T04:17:00.000Z") });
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
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-15T04:17:00.000Z") } as ScheduledController,
        { DB: {} } as Env,
        {} as ExecutionContext,
      );
      expect(log).toHaveBeenCalledWith(expect.stringContaining("reconciliation"));
      expect(JSON.stringify(log.mock.calls)).toContain("analytics unavailable");
      // 分钟 17 不触发 rollup（既有 UTC 分钟分工不受影响）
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
        { cron: "* * * * *", scheduledTime: Date.parse("2026-11-25T03:07:00Z") } as ScheduledController,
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
