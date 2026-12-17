import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFlowClickCounts } from "./flow-click-counts";
import { rollupFlowClickHour } from "./flow-click-ledger";
import { createTestD1 } from "./testing/sqlite-d1";
import { readFlowLifetimeCounts } from "./flow-click-ledger-lifetime";
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { readFileSync } = await import("node:fs");
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "./testing/edge-cache-double";
vi.mock("./edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);
/** Exposes the KV-shaped count-cache double as env.statsCache and installs it as edgeCache(). */
const statsCacheEnv = <T>(statsCache: T) => ({ statsCache, ...withEdgeCache(statsCache) });

const now = Date.parse("2026-11-10T01:23:45.000Z");
const scope = { resourceRole: "production", campaignId: "17" } as const;
const hour = "2026-11-10T00:00:00.000Z";
const lifetimeFlows = [{ flowId: "f1", createdAt: "2026-11-10T00:15:00.000Z" }];
const envelope = (data: unknown[]) => ({
  data,
  rows: data.length,
  statistics: { elapsed_ms: 1, rows_read: 2, bytes_read: 3 },
});

describe("permanent Flow counts integrated with bounded live windows", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    if (!DB.raw.prepare("SELECT name FROM sqlite_master WHERE name='flow_click_ledger_hours'").get())
      DB.exec(readFileSync("migrations/0041_flow_click_ledger.sql", "utf8"));
  });
  afterEach(() => DB.close());

  async function publish(data: unknown[] = [{ flowId: "f1", clicks: 7 }]) {
    expect(
      await rollupFlowClickHour(
        { DB, ANALYTICS_SQL: { query: vi.fn().mockResolvedValue(envelope(data)) } },
        scope,
        hour,
        { nowMs: now },
      ),
    ).toMatchObject({ ok: true });
  }
  const setup = (data: unknown[] = [{ flowId: "f1", per_hour: 4, rolling_24h: 10, tail: 3, all_time: 100 }]) => ({
    DB,
    ENVIRONMENT: "prod",
    ANALYTICS_SQL: { query: vi.fn().mockResolvedValue(envelope(data)) },
    ...statsCacheEnv({ get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) }),
  });

  it("adds durable completed hours to only the nonoverlapping current-hour tail", async () => {
    await publish();
    const env = setup();
    const counts = await fetchFlowClickCounts(env as never, "17", { now, lifetimeFlows } as never);
    expect(counts?.get("f1")).toEqual({ per_hour: 4, rolling_24h: 10, all_time: 10 });
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledOnce();
    const request = env.ANALYTICS_SQL.query.mock.calls[0][0];
    expect(request.params.tail).toBe("2026-11-10T01:00:00.000Z");
    expect(request.query).toContain("timestamp >= $day");
    expect(request.query).not.toContain("COUNT(*) AS all_time");
  });

  it("checks each Flow creation boundary independently and leaves historical gaps unknown", async () => {
    await publish();
    const env = setup([
      { flowId: "f1", per_hour: 4, rolling_24h: 10, tail: 3, all_time: 100 },
      { flowId: "f2", per_hour: 1, rolling_24h: 5, tail: 1, all_time: 20 },
      { flowId: "f3", per_hour: 2, rolling_24h: 2, tail: 2, all_time: 2 },
    ]);
    const counts = await fetchFlowClickCounts(env as never, "17", {
      now,
      lifetimeFlows: [
        ...lifetimeFlows,
        { flowId: "f2", createdAt: "2026-11-09T23:15:00.000Z" },
        { flowId: "f3", createdAt: "2026-11-10T01:05:00.000Z" },
      ],
    } as never);
    expect(counts?.get("f1")?.all_time).toBe(10);
    expect(counts?.get("f2")).toEqual({ per_hour: 1, rolling_24h: 5, all_time: null });
    expect(counts?.get("f3")?.all_time).toBe(2);
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledOnce();
  });

  it("does not require historical coverage when only short windows are requested", async () => {
    const env = setup();
    const batch = vi.spyOn(DB, "batch");
    expect((await fetchFlowClickCounts(env as never, "17", { now }))?.get("f1")).toEqual({
      per_hour: 4,
      rolling_24h: 10,
      all_time: null,
    });
    expect(batch).not.toHaveBeenCalled();
  });

  it("returns explicit unavailable lifetime values even when the live query has no Flow row", async () => {
    const env = setup([]);
    const counts = await fetchFlowClickCounts(env as never, "17", { now, lifetimeFlows } as never);
    expect(counts?.get("f1")).toEqual({ per_hour: 0, rolling_24h: 0, all_time: null });
  });

  it("keeps short windows usable when D1 coverage fails", async () => {
    const env = {
      ...setup(),
      DB: {
        prepare: vi.fn(() => {
          throw new Error("private D1 error");
        }),
        batch: vi.fn(),
      },
    };
    expect((await fetchFlowClickCounts(env as never, "17", { now, lifetimeFlows } as never))?.get("f1")).toEqual({
      per_hour: 4,
      rolling_24h: 10,
      all_time: null,
    });
  });

  it("recognizes a receipt-backed zero but never infers it from a missing receipt", async () => {
    await publish([]);
    const env = setup([]);
    expect((await fetchFlowClickCounts(env as never, "17", { now, lifetimeFlows } as never))?.get("f1")).toEqual({
      per_hour: 0,
      rolling_24h: 0,
      all_time: 0,
    });
  });

  it("scopes five-second caches to the exact trusted lifetime boundaries", async () => {
    const env = setup();
    await fetchFlowClickCounts(env as never, "17", { now, lifetimeFlows } as never);
    await fetchFlowClickCounts(env as never, "17", {
      now,
      lifetimeFlows: [{ ...lifetimeFlows[0], createdAt: "2026-11-09T23:15:00.000Z" }],
    } as never);
    expect(env.statsCache.get.mock.calls[0][0]).not.toEqual(env.statsCache.get.mock.calls[1][0]);
  });

  it("retains a validated permanent cache without repeating SQL or D1 work", async () => {
    await publish();
    const env = setup();
    await fetchFlowClickCounts(env as never, "17", { now, lifetimeFlows });
    const cached = env.statsCache.put.mock.calls[0][1];
    env.statsCache.get.mockResolvedValue(cached);
    env.ANALYTICS_SQL.query.mockClear();
    const batch = vi.spyOn(DB, "batch");
    expect((await fetchFlowClickCounts(env as never, "17", { now: now + 1, lifetimeFlows }))?.get("f1")?.all_time).toBe(
      10,
    );
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
  });

  it("does not interpret production receipts as Preview coverage", async () => {
    await publish();
    const counts = await fetchFlowClickCounts({ ...setup(), ENVIRONMENT: "preview" } as never, "17", {
      now,
      lifetimeFlows,
    });
    expect(counts?.get("f1")?.all_time).toBeNull();
  });

  it("marks a stale ledger total unknown if it contradicts the live trailing count", async () => {
    await publish();
    const counts = await fetchFlowClickCounts(
      setup([{ flowId: "f1", per_hour: 4, rolling_24h: 50, tail: 3 }]) as never,
      "17",
      { now, lifetimeFlows },
    );
    expect(counts?.get("f1")).toEqual({ per_hour: 4, rolling_24h: 50, all_time: null });
  });

  it.each(["not-a-date", "2026-11-10T03:00:00.000Z"])(
    "does not guess a creation boundary for %s",
    async (createdAt) => {
      const env = setup();
      const batch = vi.spyOn(DB, "batch");
      const counts = await fetchFlowClickCounts(env as never, "17", {
        now,
        lifetimeFlows: [{ flowId: "f1", createdAt }],
      });
      expect(counts?.get("f1")?.all_time).toBeNull();
      expect(batch).not.toHaveBeenCalled();
    },
  );

  it("reads more than forty lifetime boundaries atomically without exceeding one hundred bind parameters", async () => {
    await publish([]);
    const flows = Array.from({ length: 81 }, (_, index) => ({
      flowId: `f${index + 1}`,
      createdAt: lifetimeFlows[0].createdAt,
    }));
    const batch = vi.spyOn(DB, "batch");
    const counts = await readFlowLifetimeCounts(DB, scope, flows, { nowMs: now, timeoutMs: 1500 });
    expect(counts?.size).toBe(81);
    expect([...counts!.values()].every((count) => count === 0)).toBe(true);
    expect(batch).toHaveBeenCalledOnce();
    expect(batch.mock.calls[0][0]).toHaveLength(3);
  });

  it("refuses a corrupt published receipt instead of calling its incomplete counts permanent", async () => {
    await publish();
    DB.raw.prepare("UPDATE flow_click_ledger_snapshots SET group_count=2").run();
    const counts = await fetchFlowClickCounts(setup() as never, "17", { now, lifetimeFlows });
    expect(counts?.get("f1")?.all_time).toBeNull();
  });
});
