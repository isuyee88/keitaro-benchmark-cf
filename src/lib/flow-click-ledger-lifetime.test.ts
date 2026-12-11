import { afterEach, describe, expect, it, vi } from "vitest";
import { readFlowLifetimeCounts } from "./flow-click-ledger-lifetime";

const scope = { resourceRole: "production", campaignId: "17" } as const;
const nowMs = Date.parse("2026-11-10T01:23:45.000Z");
const flows = [{ flowId: "f1", createdAt: "2026-11-10T00:15:00.000Z" }];
const row = { flowId: "f1", coveredHours: 1, clicks: 2.5 };
const options = { nowMs, timeoutMs: 20 };
const setup = (results: unknown = [{ success: true, results: [row] }]) => ({
  prepare: vi.fn(() => ({ bind: vi.fn(() => ({})) })),
  batch: vi.fn().mockResolvedValue(results),
});
afterEach(() => vi.useRealTimers());

describe("per-Flow permanent coverage read validation", () => {
  it("accepts fractional permanent estimates only with complete receipt counts", async () => {
    const DB = setup();
    expect((await readFlowLifetimeCounts(DB as never, scope, flows, options))?.get("f1")).toBe(2.5);
    expect(DB.batch).toHaveBeenCalledTimes(1);
    expect(
      (
        await readFlowLifetimeCounts(
          setup([{ success: true, results: [{ ...row, coveredHours: 0, clicks: 0 }] }]) as never,
          scope,
          flows,
          options,
        )
      )?.get("f1"),
    ).toBeNull();
  });

  it.each(
    [
      [],
      [{ success: false, results: [row] }],
      [{ success: true }],
      [{ success: true, results: [] }],
      [{ success: true, results: [null] }],
      [{ success: true, results: [{ ...row, flowId: "other" }] }],
      [{ success: true, results: [{ ...row, coveredHours: 2 }] }],
      [{ success: true, results: [{ ...row, coveredHours: 0.5 }] }],
      [{ success: true, results: [{ ...row, coveredHours: 0, clicks: 1 }] }],
      [{ success: true, results: [{ ...row, clicks: -1 }] }],
    ].map((results) => ({ results })),
  )("returns unavailable for malformed D1 coverage: %j", async ({ results }) => {
    expect(await readFlowLifetimeCounts(setup(results) as never, scope, flows, options)).toBeNull();
  });

  it("rejects duplicate rows even when response cardinality matches the request", async () => {
    const requested = [...flows, { ...flows[0], flowId: "f2" }];
    expect(
      await readFlowLifetimeCounts(setup([{ success: true, results: [row, row] }]) as never, scope, requested, options),
    ).toBeNull();
  });

  it("leaves old history unknown without D1 and needs no receipt for a newly created current-hour Flow", async () => {
    expect((await readFlowLifetimeCounts(undefined, scope, flows, options))?.get("f1")).toBeNull();
    expect(
      (
        await readFlowLifetimeCounts(
          undefined,
          scope,
          [{ flowId: "f2", createdAt: "2026-11-10T01:05:00.000Z" }],
          options,
        )
      )?.get("f2"),
    ).toBe(0);
  });

  it("keeps historical coverage unknown when atomic batch is unavailable", async () => {
    const all = vi.fn();
    const DB = {
      prepare: vi.fn(() => ({ bind: vi.fn(() => ({ all })) })),
    };

    expect(await readFlowLifetimeCounts(DB as never, scope, flows, options)).toEqual(new Map([["f1", null]]));
    expect(DB.prepare).not.toHaveBeenCalled();
    expect(all).not.toHaveBeenCalled();
  });

  it("rejects invalid scope and duplicate/unbounded Flow requests before D1", async () => {
    const DB = setup();
    expect(await readFlowLifetimeCounts(DB as never, { ...scope, campaignId: "" }, flows, options)).toBeNull();
    expect(await readFlowLifetimeCounts(DB as never, scope, [flows[0], flows[0]], options)).toBeNull();
    expect(
      await readFlowLifetimeCounts(
        DB as never,
        scope,
        Array.from({ length: 1001 }, (_, index) => ({ ...flows[0], flowId: `f${index}` })),
        options,
      ),
    ).toBeNull();
    expect(await readFlowLifetimeCounts(DB as never, scope, flows, { ...options, nowMs: NaN })).toBeNull();
    expect(await readFlowLifetimeCounts(DB as never, scope, flows, { ...options, timeoutMs: 0 })).toBeNull();
    expect(DB.prepare).not.toHaveBeenCalled();
  });

  it("bounds D1 transport waits without converting a late read into zero", async () => {
    vi.useFakeTimers();
    const DB = setup();
    DB.batch.mockReturnValue(new Promise(() => {}));
    const pending = readFlowLifetimeCounts(DB as never, scope, flows, options);
    await vi.advanceTimersByTimeAsync(20);
    expect(await pending).toBeNull();
  });
});
