import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchFlowClickCounts } from "./flow-click-counts";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "./testing/edge-cache-double";
vi.mock("./edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);
/** Exposes the KV-shaped count-cache double as env.statsCache and installs it as edgeCache(). */
const statsCacheEnv = <T>(statsCache: T) => ({ statsCache, ...withEdgeCache(statsCache) });

const now = Date.parse("2026-11-10T01:23:45.000Z");
const row = { flowId: "f1", per_hour: 2, rolling_24h: 10, all_time: null };
const setup = (result: unknown = { data: [row] }) => ({
  ENVIRONMENT: "prod",
  ANALYTICS_SQL: { query: vi.fn().mockResolvedValue(result) },
  ...statsCacheEnv({ get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) }),
});
afterEach(() => vi.useRealTimers());

describe("bounded multiwindow Flow counters", () => {
  it("bypasses both cached reads and writes for live routing", async () => {
    const env = setup();
    env.statsCache.get.mockResolvedValue(JSON.stringify({ at: now, data: [{ ...row, per_hour: 1 }] }));
    expect((await fetchFlowClickCounts(env as never, "c1", { now, bypassCache: true }))?.get("f1")?.per_hour).toBe(2);
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledOnce();
    expect(env.statsCache.get).not.toHaveBeenCalled();
    expect(env.statsCache.put).not.toHaveBeenCalled();
    env.ANALYTICS_SQL.query.mockRejectedValue(new Error("private SQL failure"));
    expect(await fetchFlowClickCounts(env as never, "c1", { now, bypassCache: true })).toBeNull();
  });
  it("queries trailing one hour and 24 hours without claiming retained data is lifetime history", async () => {
    const env = setup();
    expect((await fetchFlowClickCounts(env as never, "c1", { now }))?.get("f1")).toEqual({
      per_hour: 2,
      rolling_24h: 10,
      all_time: null,
    });
    const query = env.ANALYTICS_SQL.query.mock.calls[0][0];
    expect(query.query).toContain('events.analyticsEngine."keitaro_click_events"');
    expect(query.query).not.toContain("_sample_interval");
    expect(query.query).toContain("LIMIT 1001");
    expect(query.params).toEqual({
      campaign: "c1",
      hour: "2026-11-10T00:23:45.000Z",
      day: "2026-11-09T01:23:45.000Z",
      tail: "2026-11-10T01:00:00.000Z",
      until: "2026-11-10T01:23:45.000Z",
    });
  });
  it("returns validated empty data as known zero instead of a query failure", async () => {
    const env = setup({ data: [] });
    expect(await fetchFlowClickCounts(env as never, "c1", { now })).toEqual(new Map());
  });
  it("accepts numeric SQL strings and fractional sample estimates", async () => {
    const env = setup({ data: [{ flowId: "f1", per_hour: "2.5", rolling_24h: "10", all_time: "100" }] });
    expect((await fetchFlowClickCounts(env as never, "c1", { now }))?.get("f1")?.per_hour).toBe(2.5);
  });
  it.each([
    {},
    { data: null },
    { data: [{}] },
    { data: [null] },
    { data: [{ ...row, flowId: "x".repeat(129) }] },
    { data: [row, row] },
    { data: [{ ...row, per_hour: null }] },
    { data: [{ ...row, per_hour: false }] },
    { data: [{ ...row, per_hour: " " }] },
    { data: [{ ...row, per_hour: "NaN" }] },
    { data: [{ ...row, per_hour: -1 }] },
    { data: [{ ...row, rolling_24h: 1e20 }] },
    { data: [{ ...row, per_hour: 11 }] },
    { data: [{ ...row, rolling_24h: 1 }] },
    { data: Array.from({ length: 1001 }, (_, i) => ({ ...row, flowId: String(i) })) },
  ])("returns unavailable for unverifiable or truncated counters: %j", async (result) => {
    const env = setup(result);
    expect(await fetchFlowClickCounts(env as never, "c1", { now })).toBeNull();
    expect(env.statsCache.put).not.toHaveBeenCalled();
  });
  it("never treats a rejected SQL binding as a successful zero", async () => {
    const env = setup();
    env.ANALYTICS_SQL.query.mockRejectedValue(new Error("private SQL error"));
    expect(await fetchFlowClickCounts(env as never, "c1", { now })).toBeNull();
  });
  it("uses a validated five-second cache isolated by dataset and campaign", async () => {
    const env = setup();
    env.statsCache.get.mockResolvedValue(JSON.stringify({ at: now - 4999, data: [row] }));
    expect((await fetchFlowClickCounts(env as never, "c1", { now }))?.get("f1")?.all_time).toBeNull();
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    await fetchFlowClickCounts({ ...env, ENVIRONMENT: "preview" } as never, "c2", { now });
    expect(env.statsCache.get.mock.calls.map((call) => call[0])).toEqual([
      "flow-click-counts:v3:keitaro_click_events:c1:short",
      "flow-click-counts:v3:keitaro_click_events_preview:c2:short",
    ]);
  });
  it.each([
    "{bad",
    JSON.stringify({ at: now + 1, data: [row] }),
    JSON.stringify({ at: now - 5000, data: [row] }),
    JSON.stringify({ at: now, data: [{}] }),
    "x".repeat(1024 * 1024 + 1),
  ])("ignores malformed, expired or future cache", async (raw) => {
    const env = setup();
    env.statsCache.get.mockResolvedValue(raw);
    expect((await fetchFlowClickCounts(env as never, "c1", { now }))?.get("f1")?.all_time).toBeNull();
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledOnce();
  });
  it("rejects a cached lifetime total that contradicts its trailing count", async () => {
    const env = setup();
    env.statsCache.get.mockResolvedValue(JSON.stringify({ at: now, data: [{ ...row, all_time: 0 }] }));
    expect((await fetchFlowClickCounts(env as never, "c1", { now }))?.get("f1")?.all_time).toBeNull();
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledOnce();
  });
  it("tolerates cache outages and schedules only a handled cache write", async () => {
    const env = setup();
    env.statsCache.get.mockRejectedValue(new Error("cache unavailable"));
    env.statsCache.put.mockRejectedValue(new Error("cache write unavailable"));
    const pending: Promise<unknown>[] = [];
    expect(
      (await fetchFlowClickCounts(env as never, "c1", { now, waitUntil: (task) => pending.push(task) }))?.get("f1")
        ?.all_time,
    ).toBeNull();
    await Promise.all(pending);
  });
  it("works without a cross-request cache binding", async () => {
    const env = setup();
    expect(
      await fetchFlowClickCounts({ ENVIRONMENT: env.ENVIRONMENT, ANALYTICS_SQL: env.ANALYTICS_SQL } as never, "c1", {
        now,
      }),
    ).not.toBeNull();
  });
  it("returns after the read deadline and never caches a late query result", async () => {
    vi.useFakeTimers();
    const env = setup();
    let resolve!: (value: unknown) => void;
    env.ANALYTICS_SQL.query.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const request = fetchFlowClickCounts(env as never, "c1", { now, deadlineMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    expect(await request).toBeNull();
    resolve({ data: [row] });
    await vi.advanceTimersByTimeAsync(1);
    expect(env.statsCache.put).not.toHaveBeenCalled();
  });
  it("returns stale-while-error fallback within 60s when AE query times out or fails", async () => {
    vi.useFakeTimers();
    const env = setup();
    // 1. Seed fresh cache at `now`
    await fetchFlowClickCounts(env as never, "c1", { now });
    const putPayload = env.statsCache.put.mock.calls[0][1];
    // 2. Advance 10s (past 5s TTL, within 60s stale window) and simulate AE timeout
    const later = now + 10_000;
    env.statsCache.get.mockResolvedValue(putPayload);
    env.ANALYTICS_SQL.query.mockReturnValue(new Promise(() => {}));
    const res = fetchFlowClickCounts(env as never, "c1", { now: later, deadlineMs: 30, allowStaleOnFailure: true });
    await vi.advanceTimersByTimeAsync(30);
    expect((await res)?.get("f1")).toEqual({ per_hour: 2, rolling_24h: 10, all_time: null });
  });
  it("supports rate-limited warning helper without spamming", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = setup();
    env.ANALYTICS_SQL.query.mockReturnValue(new Promise(() => {}));
    await Promise.all([
      (async () => {
        const p = fetchFlowClickCounts(env as never, "c-rl", { now, deadlineMs: 10, warnOnFailure: true });
        await vi.advanceTimersByTimeAsync(10);
        return p;
      })(),
    ]);
    const p2 = fetchFlowClickCounts(env as never, "c-rl", { now: now + 1000, deadlineMs: 10, warnOnFailure: true });
    await vi.advanceTimersByTimeAsync(10);
    await p2;
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
  it("does not start SQL after the deadline expires while cache is stalled", async () => {
    vi.useFakeTimers();
    const env = setup();
    let resolve!: (value: null) => void;
    env.statsCache.get.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const request = fetchFlowClickCounts(env as never, "c1", { now, deadlineMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    expect(await request).toBeNull();
    resolve(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
});
