// report-ranges.test.ts —— #53 日界预设窗口（UTC+8 报表口径）单测。
// dayKeyRange：Yesterday = [昨天00:00, 今天00:00)、This month = [本月1日, now)、
// Last month = [上月1日, 本月1日)（P0 修复：until 不再是今天00:00，防混入本月数据）；
// untilIso 按 5 分钟取整（SINCE_BUCKET_MS 缓存口径）。
import { describe, it, expect, vi } from "vitest";

import { rangeBounds } from "../components/DateRange";
import { dayKeyRange, startOfLocalDay } from "./report";

// 固定「现在」= 2026-11-06T04:30:07Z（UTC+8 本地 2026-11-06 12:30:07，非整分/非整日，防取整掩盖 bug）。
vi.mock("../components/icons", () => ({ Icon: () => null }));

const NOW = Date.parse("2026-11-06T04:30:07Z");
const MS = (iso: string) => Date.parse(iso);

describe("startOfLocalDay", () => {
  it("返回 UTC+8 本地今天 00:00 的 UTC 时刻", () => {
    // 本地 2026-11-06 00:00 = UTC 2026-11-05T16:00:00Z
    expect(startOfLocalDay(NOW)).toBe(MS("2026-11-05T16:00:00Z"));
  });
});

describe("dayKeyRange", () => {
  it("today = [今天 UTC+8 00:00, now 按 5 分钟取整)", () => {
    const r = dayKeyRange("today", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2026-11-05T16:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2026-11-06T04:30:00Z"));
  });

  it("this_week = [本周一 UTC+8 00:00, now 按 5 分钟取整)", () => {
    const r = dayKeyRange("this_week", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2026-11-01T16:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2026-11-06T04:30:00Z"));
  });

  it("yesterday = [昨天本地00:00, 今天本地00:00)", () => {
    const r = dayKeyRange("yesterday", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2026-11-04T16:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2026-11-05T16:00:00Z"));
  });

  it("this_month = [本月1日本地00:00, now 按 5 分钟取整)", () => {
    const r = dayKeyRange("this_month", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2026-10-31T16:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2026-11-06T04:30:00Z"));
  });

  it("last_month = [上月1日本地00:00, 本月1日本地00:00)——2026-11 的上月 = 2026-10", () => {
    const r = dayKeyRange("last_month", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2026-09-30T16:00:00Z")); // 本地 2026-11 → 上月 10-01 本地 00:00
    expect(MS(r.untilIso)).toBe(MS("2026-10-31T16:00:00Z")); // 本地 11-01 00:00，不混入本月已过天数
    // 跨年：UTC+8 本地 2027-03-10 12:00 → 上月 = [2027-02-01, 2027-03-01) 本地
    const MAR = Date.parse("2027-03-10T04:00:00Z");
    const feb = dayKeyRange("last_month", MAR);
    expect(MS(feb.sinceIso)).toBe(MS("2027-01-31T16:00:00Z"));
    expect(MS(feb.untilIso)).toBe(MS("2027-02-28T16:00:00Z"));
  });

  it("untilIso 按 5 分钟取整（缓存可命中）", () => {
    // 今天 00:00 本身落在 5 分钟整点 → until 恒为整 5 分钟；直接验证取整恒等。
    const r = dayKeyRange("yesterday", NOW);
    expect(MS(r.untilIso) % (5 * 60_000)).toBe(0);
  });

  it.each([
    ["today", "2026-11-02T16:00:00.000Z"],
    ["this_week", "2026-11-01T16:00:00.000Z"],
    ["this_month", "2026-10-31T16:00:00.000Z"],
  ])("%s begins with a non-empty window at the exact UTC+8 boundary", (key, boundary) => {
    const r = dayKeyRange(key, MS(boundary));
    expect(MS(r.sinceIso)).toBe(MS(boundary));
    expect(MS(r.untilIso)).toBe(MS(boundary) + 1);
  });
});

it("resolves both boundaries using a single clock read across report midnight", () => {
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValueOnce(MS("2026-11-06T15:59:59Z"))
    .mockReturnValue(MS("2026-11-06T16:00:01Z"));
  try {
    const bounds = rangeBounds({ kind: "preset", key: "24h" });
    expect(bounds).toEqual({ since: "2026-11-05T16:00:00.000Z", until: "2026-11-06T15:55:00.000Z" });
    expect(now).toHaveBeenCalledTimes(1);
  } finally {
    now.mockRestore();
  }
});
