// cache-telemetry-ae.test.ts —— #933 AE 命中率持久化：编码 + 非阻塞写点 + 缺失 dataset 静默跳过。
import { describe, expect, it, vi } from "vitest";
import {
  CACHE_TELEMETRY_INDEX,
  cacheOutcomeBrief,
  encodeCacheOutcomePoint,
  writeCacheOutcomePoint,
} from "./cache-telemetry-ae";

describe("cache-telemetry-ae", () => {
  it("编码成合规单 index 的 AE point（indexes=[__cache], doubles=[at], blobs=[outcome, cohort, layer]）", () => {
    const point = encodeCacheOutcomePoint({ layer: "offer-capacity", outcome: "hit", cohort: "memo", at: 12345 });
    expect(point.indexes).toEqual([CACHE_TELEMETRY_INDEX]);
    expect(point.indexes).toHaveLength(1);
    expect(point.doubles).toEqual([12345]);
    expect(point.blobs).toEqual(["hit", "memo", "offer-capacity"]);
  });

  it("writeCacheOutcomePoint 在 dataset 存在时非阻塞写点", () => {
    const writeDataPoint = vi.fn();
    writeCacheOutcomePoint({ writeDataPoint } as any, {
      layer: "offer-capacity",
      outcome: "miss",
      cohort: "d1",
      at: 1,
    });
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const called = writeDataPoint.mock.calls[0][0];
    expect(called.blobs[0]).toBe("miss");
    expect(called.blobs[1]).toBe("d1");
  });

  it("dataset 缺失/无 writeDataPoint 时静默跳过（不拖累热路径）", () => {
    expect(() =>
      writeCacheOutcomePoint(undefined as any, { layer: "x", outcome: "hit", cohort: "memo", at: 0 }),
    ).not.toThrow();
    expect(() =>
      writeCacheOutcomePoint({} as any, { layer: "x", outcome: "hit", cohort: "memo", at: 0 }),
    ).not.toThrow();
  });

  it("writeDataPoint 抛错时记录结构化告警且绝不向热路径抛出（防 503）", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const throwing = {
      writeDataPoint: () => {
        throw new Error("dataset not provisioned");
      },
    };
    expect(() =>
      writeCacheOutcomePoint(throwing as any, { layer: "offer-capacity", outcome: "hit", cohort: "memo", at: 0 }),
    ).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain("cache_telemetry_ae_write_failed");
    warnSpy.mockRestore();
  });

  it("cacheOutcomeBrief 供日志快速阅读", () => {
    expect(cacheOutcomeBrief({ layer: "offer-capacity", outcome: "hit", cohort: "memo", at: 0 })).toBe(
      "offer-capacity:hit:memo",
    );
  });
});
