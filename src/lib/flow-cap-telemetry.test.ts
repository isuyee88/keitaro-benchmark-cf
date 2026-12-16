// flow-cap-telemetry.test.ts —— #1187 D1 F2：Flow 容量预留/退还不可用遥测点编码 + 非阻塞写入 + 60s 限频护栏。
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLOW_CAP_TELEMETRY_INDEX,
  emitFlowCapUnavailablePoint,
  encodeFlowCapUnavailablePoint,
  resetFlowCapTelemetryForTest,
  writeFlowCapUnavailablePoint,
} from "./flow-cap-telemetry";

describe("encodeFlowCapUnavailablePoint", () => {
  it("encodes a namespaced point with reason index and campaign/flow blobs", () => {
    const point = encodeFlowCapUnavailablePoint({
      campaignId: "camp-1",
      flowId: "f1",
      reason: "reserve_unavailable",
      at: 1_700_000_000_000,
    });
    expect(FLOW_CAP_TELEMETRY_INDEX).toBe("__flow_cap");
    expect(point.indexes).toEqual([FLOW_CAP_TELEMETRY_INDEX, "reserve_unavailable"]);
    expect(point.doubles).toEqual([1_700_000_000_000]);
    expect(point.blobs).toEqual(["camp-1", "f1"]);
  });

  it("handles missing ids and the release reason", () => {
    const point = encodeFlowCapUnavailablePoint({
      campaignId: null,
      flowId: null,
      reason: "release_unavailable",
      at: 0,
    });
    expect(point.indexes).toEqual([FLOW_CAP_TELEMETRY_INDEX, "release_unavailable"]);
    expect(point.doubles).toEqual([0]);
    expect(point.blobs).toEqual(["", ""]);
  });
});

describe("writeFlowCapUnavailablePoint", () => {
  it("writes a non-blocking point when the AE binding is present", () => {
    const writeDataPoint = vi.fn();
    const record = { campaignId: "camp-1", flowId: "f1", reason: "reserve_unavailable" as const, at: 42 };
    writeFlowCapUnavailablePoint({ writeDataPoint } as any, record);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0][0]).toEqual(encodeFlowCapUnavailablePoint(record));
  });

  it("silently skips when the AE binding or writeDataPoint is absent (never throws)", () => {
    const record = { campaignId: null, flowId: null, reason: "reserve_unavailable" as const, at: 0 };
    expect(() => writeFlowCapUnavailablePoint(undefined, record)).not.toThrow();
    expect(() => writeFlowCapUnavailablePoint({} as any, record)).not.toThrow();
  });

  it("swallows a throwing writeDataPoint so telemetry never breaks the hot path", () => {
    const writeDataPoint = vi.fn().mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() =>
      writeFlowCapUnavailablePoint({ writeDataPoint } as any, {
        campaignId: null,
        flowId: null,
        reason: "release_unavailable",
        at: 0,
      }),
    ).not.toThrow();
  });
});

describe("emitFlowCapUnavailablePoint", () => {
  beforeEach(() => resetFlowCapTelemetryForTest());

  it("rate-limits AE points per (campaign, flow, reason) for 60s", () => {
    const writeDataPoint = vi.fn();
    const ae = { writeDataPoint } as any;
    const record = { campaignId: "c1", flowId: "f1", reason: "reserve_unavailable" as const };
    expect(emitFlowCapUnavailablePoint(ae, { ...record, at: 1_000 })).toBe(true);
    expect(emitFlowCapUnavailablePoint(ae, { ...record, at: 60_999 })).toBe(false);
    // Same bucket after the 60s window emits again.
    expect(emitFlowCapUnavailablePoint(ae, { ...record, at: 61_000 })).toBe(true);
    // Different flow / reason are independent buckets and are not suppressed.
    expect(emitFlowCapUnavailablePoint(ae, { ...record, flowId: "f2", at: 61_000 })).toBe(true);
    expect(emitFlowCapUnavailablePoint(ae, { ...record, reason: "release_unavailable", at: 61_000 })).toBe(true);
    expect(writeDataPoint).toHaveBeenCalledTimes(4);
  });

  it("does not consume the rate-limit window when the AE binding is absent", () => {
    const writeDataPoint = vi.fn();
    const record = { campaignId: "c1", flowId: "f1", reason: "reserve_unavailable" as const, at: 1_000 };
    expect(emitFlowCapUnavailablePoint(undefined, record)).toBe(false);
    expect(emitFlowCapUnavailablePoint({ writeDataPoint } as any, record)).toBe(true);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
  });
});
