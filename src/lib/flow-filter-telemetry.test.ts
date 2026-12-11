// flow-filter-telemetry.test.ts —— #1190 D4 F3：不可用遥测点编码 + 非阻塞写入护栏。
import { describe, expect, it, vi } from "vitest";
import {
  FLOW_FILTER_TELEMETRY_INDEX,
  encodeFlowFilterUnavailablePoint,
  flowFilterUnavailableBrief,
  writeFlowFilterUnavailablePoint,
} from "./flow-filter-telemetry";

describe("encodeFlowFilterUnavailablePoint", () => {
  it("encodes the namespaced point with reason index and bounded blobs", () => {
    const point = encodeFlowFilterUnavailablePoint({
      campaignId: "camp-1",
      flowId: "f1",
      reason: "unsupported_pattern",
      count: 2,
      at: 1_700_000_000_000,
    });
    expect(point.indexes).toEqual([FLOW_FILTER_TELEMETRY_INDEX, "unsupported_pattern"]);
    expect(point.doubles).toEqual([1_700_000_000_000]);
    expect(point.blobs).toEqual(["camp-1", "f1", "2"]);
  });

  it("handles null ids and multi-reason collapse", () => {
    const point = encodeFlowFilterUnavailablePoint({
      campaignId: null,
      flowId: null,
      reason: "count_unavailable,input_unavailable",
      count: 3,
      at: 0,
    });
    expect(point.blobs).toEqual(["", "", "3"]);
  });
});

describe("writeFlowFilterUnavailablePoint", () => {
  it("writes a non-blocking point when the AE binding is present", () => {
    const writeDataPoint = vi.fn();
    const record = { campaignId: "camp-1", flowId: null, reason: "invalid_configuration", count: 1, at: 42 };
    writeFlowFilterUnavailablePoint({ writeDataPoint } as any, record);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0]).toEqual(encodeFlowFilterUnavailablePoint(record));
  });

  it("silently skips when the AE binding or writeDataPoint is absent (never throws)", () => {
    expect(() =>
      writeFlowFilterUnavailablePoint(undefined, { campaignId: null, flowId: null, reason: "x", count: 1, at: 0 }),
    ).not.toThrow();
    expect(() =>
      writeFlowFilterUnavailablePoint({} as any, { campaignId: null, flowId: null, reason: "x", count: 1, at: 0 }),
    ).not.toThrow();
  });

  it("swallows a throwing writeDataPoint so telemetry never breaks the hot path", () => {
    const writeDataPoint = vi.fn().mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() =>
      writeFlowFilterUnavailablePoint({ writeDataPoint } as any, {
        campaignId: null,
        flowId: null,
        reason: "x",
        count: 1,
        at: 0,
      }),
    ).not.toThrow();
  });
});

describe("flowFilterUnavailableBrief", () => {
  it("summarises reason and row count", () => {
    expect(
      flowFilterUnavailableBrief({ campaignId: null, flowId: null, reason: "unsupported_pattern", count: 1, at: 0 }),
    ).toBe("unsupported_pattern");
    expect(
      flowFilterUnavailableBrief({ campaignId: null, flowId: null, reason: "input_unavailable", count: 4, at: 0 }),
    ).toBe("input_unavailable(x4)");
  });
});
