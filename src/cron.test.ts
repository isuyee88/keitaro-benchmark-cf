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
}));

vi.mock("./lib/postback-outbox", () => ({ drainPostbackOutbox: mocks.drainPostbackOutbox }));
vi.mock("./lib/admin-logs", () => ({
  postbackResultsToLogs: mocks.postbackResultsToLogs,
  batchInsertAdminLogs: mocks.batchInsertAdminLogs,
}));
vi.mock("./lib/rollup", () => ({
  recentCompleteHours: vi.fn(() => ["2026-11-07T23:00:00.000Z"]),
  runRollup: mocks.runRollup,
}));
vi.mock("./lib/domain-check", () => ({ runDomainChecks: mocks.runDomainChecks }));
vi.mock("./lib/monitoring", () => ({ runDueMonitoringTasks: mocks.runDueMonitoringTasks }));
vi.mock("./lib/flow-runtime-mutation", () => ({ drainFlowRuntimePublications: mocks.drainFlowRuntimePublications }));
vi.mock("./lib/runtime-snapshot-repair", () => ({ repairRuntimeSnapshots: mocks.repairRuntimeSnapshots }));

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
    const DB = {
      prepare: vi.fn(() => ({
        bind: vi.fn(() => ({ all: vi.fn().mockResolvedValue({ success: true, results: [] }) })),
      })),
    };
    const AE_STATS_CACHE = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) };
    const env = { DB, AE_STATS_CACHE, ENVIRONMENT: "prod" } as unknown as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:07:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    expect(DB.prepare).toHaveBeenCalled();
    expect(AE_STATS_CACHE.get).toHaveBeenCalledWith("flow-click-ledger:cursor:production");
    expect(mocks.runRollup).toHaveBeenCalledOnce();
  });
});
