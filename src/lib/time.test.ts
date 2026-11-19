// time.test.ts —— PERF1：默认时间窗按 5 分钟取整，保证缓存键稳定。
import { describe, it, expect } from "vitest";

import { SINCE_BUCKET_MS, defaultSince, isValidSince, sinceFromQuery, startOfReportDay, utcOffsetMs } from "./time";

describe("defaultSince", () => {
  it("按 5 分钟向下取整（近 24h）", () => {
    const now = Date.parse("2026-11-04T12:03:22.000Z");
    // 24h 前 = 2026-11-03T12:03:22Z → 向下取整到 12:00
    expect(defaultSince(24, now)).toBe("2026-11-03T12:00:00.000Z");
  });

  it("同一 5 分钟窗口内不同 now 得到同一 since（缓存键稳定）", () => {
    const a = defaultSince(1, Date.parse("2026-11-04T12:00:01.000Z"));
    const b = defaultSince(1, Date.parse("2026-11-04T12:04:59.000Z"));
    expect(a).toBe(b);
    expect(a).toBe("2026-11-04T11:00:00.000Z");
  });

  it("跨桶边界后 since 变化", () => {
    const a = defaultSince(1, Date.parse("2026-11-04T12:04:59.999Z"));
    const b = defaultSince(1, Date.parse("2026-11-04T12:05:00.000Z"));
    expect(Date.parse(b) - Date.parse(a)).toBe(SINCE_BUCKET_MS);
  });
});

describe("sinceFromQuery / isValidSince", () => {
  it("显式 since 原样透传", () => {
    expect(sinceFromQuery("2026-11-01T00:00:00Z")).toBe("2026-11-01T00:00:00Z");
  });

  it("拒绝超长或不可解析的时间", () => {
    expect(isValidSince(undefined)).toBe(true);
    expect(isValidSince("2026-11-01T00:00:00Z")).toBe(true);
    expect(isValidSince("not-a-date")).toBe(false);
    expect(isValidSince("x".repeat(65))).toBe(false);
  });
});

describe("#434 报表时区可配置", () => {
  const now = Date.parse("2026-11-04T12:00:00.000Z");
  it("utcOffsetMs 各 IANA 正确", () => {
    expect(utcOffsetMs("Asia/Shanghai", now)).toBe(8 * 3600_000);
    expect(utcOffsetMs("Asia/Tokyo", now)).toBe(9 * 3600_000);
    expect(utcOffsetMs("UTC", now)).toBe(0);
    expect(utcOffsetMs("Foo/Bar", now)).toBe(8 * 3600_000); // 非法 → 回退 UTC+8
  });
  it("默认 Asia/Shanghai 与历史一致；换时区日界随之移动", () => {
    expect(startOfReportDay(now)).toBe("2026-11-04T16:00:00.000Z".replace("2026-11-04T16", "2026-11-03T16"));
    expect(startOfReportDay(now)).toBe("2026-11-03T16:00:00.000Z"); // Beijing 11-04 00:00 = UTC 11-03 16:00
    expect(startOfReportDay(now, "Asia/Tokyo")).toBe("2026-11-03T15:00:00.000Z"); // Tokyo +9
    expect(startOfReportDay(now, "UTC")).toBe("2026-11-04T00:00:00.000Z");
  });
});
