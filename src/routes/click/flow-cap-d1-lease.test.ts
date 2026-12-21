import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowConfig } from "../../lib/flow-config";
import { resetFlowCapExhaustedMemo, reserveFlowCap } from "./flow-cap";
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
    expect(first).toEqual({ reached: false, reservationId: null });
    expect(uniqueGet).not.toHaveBeenCalled();
    expect(fakeD1.first).toHaveBeenCalledTimes(1);
    expect(fakeD1.run).toHaveBeenCalledTimes(1);

    const second = await reserveFlowCap(state, "cmp-1", makeFlow(100));
    expect(second).toEqual({ reached: false, reservationId: null });
    expect(uniqueGet).not.toHaveBeenCalled();
    expect(fakeD1.first).toHaveBeenCalledTimes(1);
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
