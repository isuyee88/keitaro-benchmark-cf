// click-snapshot-ae.test.ts —— 统一 AE 点击快照与单路径转化上下文水合单测（#1746 PR 2.5）。
import { describe, expect, it, vi } from "vitest";

import { AE_ATTRIBUTION_LOOKBACK_DAYS, fetchClickSnapshotRowsFromAe, safeJsonObject } from "./click-snapshot-ae";
import { hydrateConversionContext } from "../routes/postback/write-and-effects";
import type { Env } from "../types";

describe("click-snapshot-ae", () => {
  it("统一归因回溯窗口为 90 天，并按 clickId 去重查询 AE 快照", async () => {
    expect(AE_ATTRIBUTION_LOOKBACK_DAYS).toBe(90);
    expect(safeJsonObject('{"site":"198"}')).toEqual({ site: "198" });
    expect(safeJsonObject("[]")).toEqual({});
    expect(safeJsonObject("{bad")).toEqual({});

    const query = vi.fn(async () => ({ data: [{ clickId: "clk-1", country: "US" }] }));
    const env = { ANALYTICS_SQL: { query } } as unknown as Env;
    const beforeMs = Date.now();
    const rows = await fetchClickSnapshotRowsFromAe(env, ["clk-1", "clk-1", null, undefined, ""]);
    expect(rows).toEqual([{ clickId: "clk-1", country: "US" }]);
    expect(query).toHaveBeenCalledTimes(1);
    const callArg = (query.mock.calls[0] as unknown[])[0] as { query: string; params: Record<string, string> };
    expect(callArg.params.id0).toBe("clk-1");
    expect(callArg.params.id1).toBeUndefined();
    const sinceMs = Date.parse(callArg.params.since);
    const diffDays = (beforeMs - sinceMs) / (24 * 3600_000);
    expect(diffDays).toBeGreaterThan(89.9);
    expect(diffDays).toBeLessThan(90.1);
  });
});

describe("hydrateConversionContext", () => {
  const rec = { campaignId: "1", clickId: "clk-1", conversionId: "conv-1" };
  const runtime = { privacy: { allowCollectingData: true }, privacySnapshotConfirmed: true };

  it("DO 已解析上下文（resolved > 0）时跳过 AE 维度回填，避免重复查 AE 与写 D1", async () => {
    const drainContexts = vi.fn(async () => ({ attempted: 1, resolved: 1, deferred: 0 }));
    const backfillDimensions = vi.fn(async () => ({ attempted: 1, updated: 1, missingClickIds: [], retired: 1 }));
    const source = await hydrateConversionContext({} as Env, rec, runtime, {
      drainContexts,
      backfillDimensions,
    });
    expect(source).toBe("do");
    expect(drainContexts).toHaveBeenCalledTimes(1);
    expect(backfillDimensions).not.toHaveBeenCalled();
  });

  it("DO 未解析（resolved === 0）或抛错时回退至 AE 维度回填", async () => {
    const drainEmpty = vi.fn(async () => ({ attempted: 1, resolved: 0, deferred: 1 }));
    const backfill = vi.fn(async () => ({ attempted: 1, updated: 1, missingClickIds: [], retired: 1 }));
    const s1 = await hydrateConversionContext({} as Env, rec, runtime, {
      drainContexts: drainEmpty,
      backfillDimensions: backfill,
    });
    expect(s1).toBe("ae");
    expect(backfill).toHaveBeenCalledTimes(1);

    const drainBoom = vi.fn(async () => {
      throw new Error("do down");
    });
    const backfill2 = vi.fn(async () => ({ attempted: 1, updated: 0, missingClickIds: ["clk-1"], retired: 0 }));
    const s2 = await hydrateConversionContext({} as Env, rec, runtime, {
      drainContexts: drainBoom,
      backfillDimensions: backfill2,
    });
    expect(s2).toBe("ae");
    expect(backfill2).toHaveBeenCalledTimes(1);
  });

  it("CLICK_RAW_CONTEXT_MODE=off 时跳过 DO drain，直接走 AE 维度回填", async () => {
    const drainContexts = vi.fn(async () => ({ attempted: 1, resolved: 1, deferred: 0 }));
    const backfillDimensions = vi.fn(async () => ({ attempted: 1, updated: 1, missingClickIds: [], retired: 1 }));
    const source = await hydrateConversionContext({ CLICK_RAW_CONTEXT_MODE: "off" } as unknown as Env, rec, runtime, {
      drainContexts,
      backfillDimensions,
    });
    expect(source).toBe("ae");
    expect(drainContexts).not.toHaveBeenCalled();
    expect(backfillDimensions).toHaveBeenCalledTimes(1);
  });
});
