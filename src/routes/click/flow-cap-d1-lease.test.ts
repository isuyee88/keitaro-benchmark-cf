import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowConfig } from "../../lib/flow-config";
import { releaseFlowCap, resetFlowCapExhaustedMemo, reserveFlowCap } from "./flow-cap";
import type { ClickRuntimeState } from "./types";

function makeFlow(limit: number): FlowConfig {
  return {
    flowId: "flow-1",
    name: "Capped Flow",
    enabled: true,
    filters: JSON.stringify({
      __mode: "AND",
      limit_clicks: [String(limit)],
    }),
  } as unknown as FlowConfig;
}

function makeFakeD1(initialLeased: number, capLimit: number) {
  let leased = initialLeased;
  const first = vi.fn(async () => ({
    leased_count: leased,
    cap_limit: capLimit,
    window_end_ms: Date.now() + 3_600_000,
  }));
  const run = vi.fn(async (values: unknown[]) => {
    const grant = Number(values[1] ?? 0);
    if (leased + grant > capLimit) return { success: true, meta: { changes: 0 } };
    leased += grant;
    return { success: true, meta: { changes: 1 } };
  });
  const prepare = vi.fn(() => {
    let boundValues: unknown[] = [];
    const stmt = {
      bind: (...values: unknown[]) => {
        boundValues = values;
        return stmt;
      },
      first: () => first(),
      run: () => run(boundValues),
    };
    return stmt;
  });
  return { DB: { prepare }, first, run, prepare };
}

describe("reserveFlowCap FLOW_CAP_BACKEND=d1_lease (#1780 DO-RM-3)", () => {
  beforeEach(() => {
    resetFlowCapExhaustedMemo();
    vi.clearAllMocks();
  });

  it("admits clicks via D1 lease pool with zero DO calls when FLOW_CAP_BACKEND=d1_lease", async () => {
    const fakeD1 = makeFakeD1(0, 100);
    const uniqueGet = vi.fn();
    const state = {
      env: {
        FLOW_CAP_BACKEND: "d1_lease",
        DB: fakeD1.DB,
        UNIQUE_DO: { get: uniqueGet, idFromName: vi.fn() },
      },
      options: { dryRun: false },
      hasExecutionCtx: true,
    } as unknown as ClickRuntimeState;

    const first = await reserveFlowCap(state, "cmp-1", makeFlow(100));
    expect(first.reached).toBe(false);
    expect(first.reservationId).toMatch(/^d1lease:cmp-1:flow-1:rolling_24h:/);
    expect(uniqueGet).not.toHaveBeenCalled();
    expect(fakeD1.first).toHaveBeenCalledTimes(1);
    expect(fakeD1.run).toHaveBeenCalledTimes(1);

    const second = await reserveFlowCap(state, "cmp-1", makeFlow(100));
    expect(second.reached).toBe(false);
    expect(second.reservationId).toMatch(/^d1lease:cmp-1:flow-1:rolling_24h:/);
    expect(uniqueGet).not.toHaveBeenCalled();
    expect(fakeD1.first).toHaveBeenCalledTimes(1);
  });

  it("refunds d1_lease reservation via releaseFlowCap and rolls back partial multi-cap failure (#1780)", async () => {
    const bucketLeased = new Map<string, number>();
    const prepare = vi.fn(() => {
      let boundValues: unknown[] = [];
      const stmt = {
        bind: (...values: unknown[]) => {
          boundValues = values;
          return stmt;
        },
        first: async () => {
          const key = String(boundValues[0] ?? "");
          const isAllTime = key.includes(":lifetime:");
          const capLimit = isAllTime ? 1 : 1;
          const leased = bucketLeased.get(key) ?? (isAllTime ? 1 : 0);
          return { leased_count: leased, cap_limit: capLimit, window_end_ms: Date.now() + 3_600_000 };
        },
        run: async () => {
          const key = String(boundValues[0] ?? "");
          const grant = Number(boundValues[1] ?? 0);
          const cur = bucketLeased.get(key) ?? 0;
          if (cur + grant > 1) return { success: true, meta: { changes: 0 } };
          bucketLeased.set(key, cur + grant);
          return { success: true, meta: { changes: 1 } };
        },
      };
      return stmt;
    });

    const state = {
      env: { FLOW_CAP_BACKEND: "d1_lease", DB: { prepare } },
      options: { dryRun: false },
      hasExecutionCtx: true,
    } as unknown as ClickRuntimeState;

    // 1) Multi-cap flow: per_hour (limit 1, available) + all_time (limit 1, already exhausted)
    const multiCapFlow = {
      flowId: "flow-multi",
      name: "Multi Cap",
      enabled: true,
      filters: JSON.stringify({
        version: 2,
        mode: "AND",
        rows: [
          { type: "limit_clicks", mode: "IS", window: "per_hour", values: ["1"] },
          { type: "limit_clicks", mode: "IS", window: "all_time", values: ["1"] },
        ],
      }),
    } as unknown as FlowConfig;

    const failed = await reserveFlowCap(state, "cmp-m", multiCapFlow);
    expect(failed).toEqual({ reached: true, reservationId: null });

    // Because per_hour click was rolled back into the isolate pool, a per_hour-only check MUST still admit!
    const hourlyOnlyFlow = {
      flowId: "flow-multi",
      name: "Hourly Cap",
      enabled: true,
      filters: JSON.stringify({
        version: 2,
        mode: "AND",
        rows: [{ type: "limit_clicks", mode: "IS", window: "per_hour", values: ["1"] }],
      }),
    } as unknown as FlowConfig;
    const admitted = await reserveFlowCap(state, "cmp-m", hourlyOnlyFlow);
    expect(admitted.reached).toBe(false);
    expect(admitted.reservationId).toMatch(/^d1lease:cmp-m:flow-multi:hourly:/);

    // 2) Releasing that reservation refunds the single click even though capLimit=1 emptied the pool entry
    await releaseFlowCap(state, "cmp-m", "flow-multi", admitted.reservationId);
    const reAdmitted = await reserveFlowCap(state, "cmp-m", hourlyOnlyFlow);
    expect(reAdmitted.reached).toBe(false);
    expect(reAdmitted.reservationId).toMatch(/^d1lease:cmp-m:flow-multi:hourly:/);
  });

  it("rejects exhausted flow caps via d1_lease with zero DO calls", async () => {
    const fakeD1 = makeFakeD1(50, 50);
    const uniqueGet = vi.fn();
    const state = {
      env: {
        FLOW_CAP_BACKEND: "d1_lease",
        DB: fakeD1.DB,
        UNIQUE_DO: { get: uniqueGet, idFromName: vi.fn() },
      },
      options: { dryRun: false },
      hasExecutionCtx: true,
    } as unknown as ClickRuntimeState;

    const res = await reserveFlowCap(state, "cmp-2", makeFlow(50));
    expect(res).toEqual({ reached: true, reservationId: null });
    expect(uniqueGet).not.toHaveBeenCalled();
  });

  it("keeps default UniqueShard DO path untouched when FLOW_CAP_BACKEND is unset", async () => {
    const reserveFlowClick = vi.fn().mockResolvedValue({ admitted: true, reservationId: "res-1" });
    const uniqueGet = vi.fn().mockReturnValue({ reserveFlowClick });
    const state = {
      env: {
        UNIQUE_DO: { get: uniqueGet, idFromName: vi.fn().mockReturnValue("id-1") },
      },
      options: { dryRun: false },
      hasExecutionCtx: true,
    } as unknown as ClickRuntimeState;

    const res = await reserveFlowCap(state, "cmp-3", makeFlow(100));
    expect(res).toEqual({ reached: false, reservationId: "res-1" });
    expect(uniqueGet).toHaveBeenCalledTimes(1);
    expect(reserveFlowClick).toHaveBeenCalledTimes(1);
  });
});
