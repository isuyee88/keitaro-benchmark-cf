// report-range.test.ts —— #232 报表日期预设统一契约（年/全时段扩展）单测。
// 口径见 report-range.ts 头注释：UTC+8 固定偏移（无 DST 跳变）、周一为周起点、
// Last N days = 滚动 N×24h、左闭右开 [since, until)、当前周期 until 按 5 分钟取整。
import { describe, it, expect } from "vitest";

import { EXTRA_REPORT_RANGES, yearKeyRange } from "./report-range";
import { RANGES, dayKeyRange, presetRange, sinceFromHours, dayKeyRangeTz, startOfLocalDayTz } from "./report";

const MS = (iso: string) => Date.parse(iso);

// 固定「现在」= 2026-11-06T04:30:07Z（UTC+8 本地 2026-11-06 12:30:07，非整分/非整日）。
const NOW = Date.parse("2026-11-06T04:30:07Z");

describe("EXTRA_REPORT_RANGES（统一预设集并集）", () => {
  it("在既有 9 预设之后追加 This year / Last year / All time，既有键与顺序不变", () => {
    expect(RANGES.map((r) => r.key)).toEqual([
      "24h",
      "yesterday",
      "this_week",
      "3d",
      "7d",
      "14d",
      "30d",
      "this_month",
      "last_month",
      "this_year",
      "last_year",
      "all",
    ]);
    expect(EXTRA_REPORT_RANGES.map((r) => r.label)).toEqual(["This year", "Last year", "All time"]);
  });

  it("presetRange 接受新键、仍拒绝未知键", () => {
    expect(presetRange("this_year")).toBe("this_year");
    expect(presetRange("last_year")).toBe("last_year");
    expect(presetRange("all")).toBe("all");
    expect(presetRange("decade")).toBeNull();
  });
});

describe("yearKeyRange（UTC+8 年界）", () => {
  it("this_year = [本地今年1月1日00:00, 当前 5 分钟桶)", () => {
    const r = yearKeyRange("this_year", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2025-12-31T16:00:00Z")); // 本地 2026-01-01 00:00
    expect(MS(r.untilIso)).toBe(MS("2026-11-06T04:30:00Z")); // 当前 5 分钟桶
  });

  it("this_year 在本地年初边界产生非空窗口（月首/年初同源防 since==until）", () => {
    // 本地 2026-01-01 00:00 = UTC 2025-12-31T16:00:00Z
    const r = yearKeyRange("this_year", MS("2025-12-31T16:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2025-12-31T16:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2025-12-31T16:00:00Z") + 1);
  });

  it("last_year = [去年1月1日, 今年1月1日) 本地，until 不含今年已过天数", () => {
    const r = yearKeyRange("last_year", NOW);
    expect(MS(r.sinceIso)).toBe(MS("2024-12-31T16:00:00Z")); // 本地 2025-01-01 00:00
    expect(MS(r.untilIso)).toBe(MS("2025-12-31T16:00:00Z")); // 本地 2026-01-01 00:00
  });

  it("last_year 跨年（2027-03）落到 2026 整年", () => {
    const r = yearKeyRange("last_year", Date.parse("2027-03-10T04:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2025-12-31T16:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2026-12-31T16:00:00Z"));
  });

  it("闰日 2024-02-29 当天：this_year 自 2024 年初、last_year 为完整非闰 2023 年", () => {
    // 本地 2024-02-29 12:00 = UTC 2024-02-29T04:00:00Z
    const now = Date.parse("2024-02-29T04:00:00Z");
    const ty = yearKeyRange("this_year", now);
    expect(MS(ty.sinceIso)).toBe(MS("2023-12-31T16:00:00Z")); // 本地 2024-01-01 00:00
    const ly = yearKeyRange("last_year", now);
    expect(MS(ly.sinceIso)).toBe(MS("2022-12-31T16:00:00Z")); // 本地 2023-01-01 00:00
    expect(MS(ly.untilIso)).toBe(MS("2023-12-31T16:00:00Z")); // 本地 2024-01-01 00:00
  });

  it("all = [epoch, 当前 5 分钟桶)——Keitaro All time 无下界语义", () => {
    const r = yearKeyRange("all", NOW);
    expect(r.sinceIso).toBe("1970-01-01T00:00:00.000Z");
    expect(MS(r.untilIso)).toBe(MS("2026-11-06T04:30:00Z"));
  });

  it("未知键显式抛错（不静默回落成别的窗口）", () => {
    expect(() => yearKeyRange("decade", NOW)).toThrow();
  });
});

describe("report.ts dayKeyRange 对新键的委托", () => {
  it("dayKeyRange('this_year' | 'last_year' | 'all') 与 yearKeyRange 一致", () => {
    expect(dayKeyRange("this_year", NOW)).toEqual(yearKeyRange("this_year", NOW));
    expect(dayKeyRange("last_year", NOW)).toEqual(yearKeyRange("last_year", NOW));
    expect(dayKeyRange("all", NOW)).toEqual(yearKeyRange("all", NOW));
  });

  it("既有键不受影响：未知 key 仍回落 yesterday，today 仍为 UTC+8 日界", () => {
    // 未知键回落 yesterday 是 report.ts 既有契约，扩展不得改变。
    expect(dayKeyRange("bogus", NOW)).toEqual(dayKeyRange("yesterday", NOW));
    expect(MS(dayKeyRange("today", NOW).sinceIso)).toBe(MS("2026-11-05T16:00:00Z"));
  });
});

describe("时区/DST 契约口径", () => {
  it("Last N days 为滚动窗口：Last 7 days 恒 168h（不随时区 DST 伸缩）", () => {
    // 与聚合页一致：since 与 until 都按 5 分钟取整（DateRange.rangeSinceIso/rangeUntilIso），
    // 窗口长度 = until 桶 - since 桶 = 恒 168h；此处显式取 until 桶再度量。
    const untilBucket = Math.floor(NOW / (5 * 60_000)) * (5 * 60_000);
    const since = Date.parse(sinceFromHours(24 * 7, NOW));
    expect(untilBucket - since).toBe(168 * 3600_000);
  });

  it("年界由固定 UTC+8 偏移推出，与日历日同一时轴（this_year起点=当天00:00粒度）", () => {
    // 本地 2026-06-15 08:00 = UTC 2026-06-15T00:00:00Z
    const r = yearKeyRange("this_year", Date.parse("2026-06-15T00:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2025-12-31T16:00:00Z"));
  });
});

describe("#948 dayKeyRangeTz（日界预设时区感知）", () => {
  it("上海 = 既有 UTC+8 口径（字节一致）", () => {
    for (const key of ["today", "yesterday", "this_week", "this_month", "last_month"] as const) {
      expect(dayKeyRangeTz(key, "Asia/Shanghai", NOW)).toEqual(dayKeyRange(key, NOW));
    }
    expect(startOfLocalDayTz("Asia/Shanghai", NOW)).toBe(MS("2026-11-05T16:00:00Z"));
  });

  it("纽约 yesterday 按本地 00:00（12月 -5h，05:00Z）", () => {
    const r = dayKeyRangeTz("yesterday", "America/New_York", Date.parse("2026-12-06T12:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2026-12-05T05:00:00Z"));
    expect(MS(r.untilIso)).toBe(MS("2026-12-06T05:00:00Z"));
  });

  it("纽约 this_month 按本地月 1 日 00:00（6月 EDT -4，04:00Z）", () => {
    const r = dayKeyRangeTz("this_month", "America/New_York", Date.parse("2026-06-15T12:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2026-06-01T04:00:00Z"));
  });

  it("纽约 this_week 以周一本地 00:00 起（11 月初跨越秋令切换日仍对齐真实周一）", () => {
    // 2026-11-03 周二的本地凌晨起算：周一 = 11-02 本地00:00 = 05:00Z（EST）。
    const r = dayKeyRangeTz("this_week", "America/New_York", Date.parse("2026-11-03T12:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2026-11-02T05:00:00Z"));
  });

  it("today 本地 00:00 = 该时区日界起点（与 startOfLocalDayTz 一致）", () => {
    const r = dayKeyRangeTz("today", "America/New_York", Date.parse("2026-06-15T12:00:00Z"));
    expect(MS(r.sinceIso)).toBe(MS("2026-06-15T04:00:00Z"));
  });
});
