import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  drainPostbackOutbox: vi.fn(),
  postbackResultsToLogs: vi.fn(),
  batchInsertAdminLogs: vi.fn(),
  runRollup: vi.fn(),
  runDomainChecks: vi.fn(),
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

import { scheduled } from "./cron";
import type { Env } from "./types";

describe("scheduled worker tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.drainPostbackOutbox.mockResolvedValue({ attempted: 0, delivered: 0, failed: 0, deferred: 0, results: [] });
    mocks.postbackResultsToLogs.mockReturnValue([]);
    mocks.runRollup.mockResolvedValue([]);
    mocks.runDomainChecks.mockResolvedValue({ total: 0, failed: 0, results: [] });
  });

  it("drains the durable postback outbox every minute", async () => {
    const env = { DB: {} } as Env;
    await scheduled(
      { cron: "* * * * *", scheduledTime: Date.parse("2026-11-08T00:08:00.000Z") } as ScheduledController,
      env,
      {} as ExecutionContext,
    );

    expect(mocks.drainPostbackOutbox).toHaveBeenCalledWith(env.DB);
    expect(mocks.runRollup).not.toHaveBeenCalled();
    expect(mocks.runDomainChecks).not.toHaveBeenCalled();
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
});
