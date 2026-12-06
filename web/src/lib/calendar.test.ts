// calendar.test.ts —— #117：DateRange 抽出的日历纯函数单测（UTC+8 口径、周一起 6x7 网格）。
import { describe, expect, it } from "vitest";

import {
  TZ_OFFSET_MS,
  customRangeFromDayKeys,
  customRangeToDayKeys,
  customRangeFromQueryValues,
  customRangeToQueryValues,
  dateTimeLocalToIso,
  isoToDateTimeLocal,
  dayOrdinal,
  monthAnchorUtc,
  monthGrid,
  nextMonth,
  tzOffsetMs,
  dayKeyStartUtcTz,
  isoToDayKeyTz,
  dayOrdinalTz,
} from "./calendar";

/** UTC+8 轴某年月日 00:00 的 UTC 时刻。 */
const localDay = (y: number, m1: number, d: number) => Date.UTC(y, m1 - 1, d) - TZ_OFFSET_MS;

describe("monthAnchorUtc", () => {
  it("返回本地（UTC+8）1 日 00:00 的 UTC 时刻", () => {
    expect(monthAnchorUtc(2026, 10)).toBe(localDay(2026, 11, 1)); // month 0-11：10 = 11 月
    expect(monthAnchorUtc(2026, 0)).toBe(localDay(2026, 1, 1));
  });

  it("month 越界自动进退位（13 = 次年 2 月...实为次年 2 月的 0-11 语义 = 1）", () => {
    expect(monthAnchorUtc(2026, 13)).toBe(monthAnchorUtc(2027, 1));
    expect(monthAnchorUtc(2026, -1)).toBe(monthAnchorUtc(2025, 11));
  });
});

describe("dayOrdinal", () => {
  it("UTC+8 轴每日 00:00 序数连续且 +1 递进", () => {
    const a = dayOrdinal(localDay(2026, 11, 7));
    expect(dayOrdinal(localDay(2026, 11, 8))).toBe(a + 1);
    expect(dayOrdinal(localDay(2026, 11, 6))).toBe(a - 1);
  });

  it("dayOrdinal(0) = 0（epoch 日 1970-01-01 在 UTC+8 轴仍是 0 序数：floor(8/24)=0）", () => {
    expect(dayOrdinal(0)).toBe(0);
  });
});

describe("monthGrid", () => {
  it("2026-11：首日 11-01 是周六 → 补 5 天（10-26 周一起），42 格", () => {
    const grid = monthGrid(monthAnchorUtc(2026, 10));
    expect(grid).toHaveLength(42);
    expect(grid[0].label).toBe(26); // 2026-10-26 周一
    expect(grid[0].muted).toBe(true);
    expect(grid[5].label).toBe(31); // 10-31 周六（第 6 格）
    expect(grid[5].muted).toBe(true);
    expect(grid[6].label).toBe(1); // 第一行末位 = 11-01（周日）
    expect(grid[6].muted).toBe(false);
    expect(grid[36].label).toBe(1); // 12-01 起 muted（10-26 起网格：11-30 在第 35 格）
    expect(grid[36].muted).toBe(true);
    expect(grid[35].label).toBe(30); // 11-30
    expect(grid[35].muted).toBe(false);
    // 当月格全非 muted（30 天），当月外格（前 6 + 后 6）全 muted
    expect(grid.filter((c) => !c.muted)).toHaveLength(30);
  });

  it("2026-02：28 天，首日周日 → 补 6，尾 12 格补位", () => {
    const grid = monthGrid(monthAnchorUtc(2026, 1));
    expect(grid.filter((c) => !c.muted)).toHaveLength(28);
    expect(grid[6].label).toBe(1);
    expect(grid[33].label).toBe(28);
    expect(grid[34].muted).toBe(true);
  });

  it("2026-03：首日周六 → 补 5（2 月底 muted）", () => {
    const grid = monthGrid(monthAnchorUtc(2026, 2));
    expect(grid[0].label).toBe(23); // 2026-02-23 周一起
    expect(grid[0].muted).toBe(true);
    expect(grid[5].muted).toBe(true); // 02-28
    expect(grid[6].label).toBe(1); // 03-01 周日
    expect(grid[6].muted).toBe(false);
    expect(grid[36].label).toBe(31); // 03-31
    expect(grid[36].muted).toBe(false);
    expect(grid[37].muted).toBe(true); // 04-01 起补位
    expect(grid.filter((c) => !c.muted)).toHaveLength(31);
  });
});

describe("nextMonth", () => {
  it("跨年进位 12 月 → 次年 1 月", () => {
    expect(nextMonth(monthAnchorUtc(2026, 11))).toBe(monthAnchorUtc(2027, 0));
  });
  it("普通月 +1", () => {
    expect(nextMonth(monthAnchorUtc(2026, 10))).toBe(monthAnchorUtc(2026, 11));
  });
});

describe("#120 custom 区间 URL 序列化", () => {
  it("roundtrip：customRangeToDayKeys → customRangeFromDayKeys 还原同区间", () => {
    const r = {
      sinceIso: new Date(Date.UTC(2026, 10, 1) - TZ_OFFSET_MS).toISOString(),
      untilIso: new Date(Date.UTC(2026, 10, 6) - TZ_OFFSET_MS).toISOString(),
    };
    const k = customRangeToDayKeys(r);
    expect(k.since).toBe("2026-11-01");
    expect(k.until).toBe("2026-11-05"); // untilIso 是 11-06 00:00，编码减回 end 日
    const back = customRangeFromDayKeys(k.since, k.until);
    expect(back?.sinceIso).toBe(r.sinceIso);
    expect(back?.untilIso).toBe(r.untilIso);
  });
  it("还原语义：since = 该日 00:00 UTC+8，until = end+1 天 00:00（左闭右开）", () => {
    const r = customRangeFromDayKeys("2026-11-02", "2026-11-05")!;
    expect(new Date(Date.parse(r.sinceIso) + TZ_OFFSET_MS).toISOString()).toBe("2026-11-02T00:00:00.000Z");
    expect(new Date(Date.parse(r.untilIso) + TZ_OFFSET_MS).toISOString()).toBe("2026-11-06T00:00:00.000Z");
  });
  it("非法参数回退 null：非日期格式 / until < since / 缺参", () => {
    expect(customRangeFromDayKeys("bogus", "2026-11-05")).toBeNull();
    expect(customRangeFromDayKeys("2026-11-05", "2026-11-02")).toBeNull();
    expect(customRangeFromDayKeys(null, "2026-11-05")).toBeNull();
    expect(customRangeFromDayKeys("2026-11-02", null)).toBeNull();
  });
  it("rejects impossible calendar dates instead of normalizing or throwing", () => {
    expect(customRangeFromDayKeys("2026-11-01", "2026-99-01")).toBeNull();
    expect(customRangeFromDayKeys("2026-02-30", "2026-03-02")).toBeNull();
    expect(customRangeFromDayKeys("2024-02-29", "2024-02-29")).not.toBeNull();
    expect(customRangeFromDayKeys("2025-02-29", "2025-03-01")).toBeNull();
  });
  it("同日区间合法：since == until", () => {
    const r = customRangeFromDayKeys("2026-11-05", "2026-11-05")!;
    expect(new Date(Date.parse(r.untilIso) + TZ_OFFSET_MS).toISOString()).toBe("2026-11-06T00:00:00.000Z");
  });
});

describe("custom date-time ranges", () => {
  it("converts datetime-local values in the reporting UTC+8 timezone", () => {
    const iso = dateTimeLocalToIso("2026-11-09T09:30");
    expect(iso).toBe("2026-11-09T01:30:00.000Z");
    expect(isoToDateTimeLocal(iso!)).toBe("2026-11-09T09:30");
  });

  it("rejects malformed local date-time values", () => {
    expect(dateTimeLocalToIso("not-a-date")).toBeNull();
    expect(dateTimeLocalToIso("2026-02-31T09:30")).toBeNull();
  });

  it("roundtrips precise custom times through URL query values", () => {
    const range = {
      sinceIso: "2026-11-09T01:30:00.000Z",
      untilIso: "2026-11-09T04:45:00.000Z",
    };
    const query = customRangeToQueryValues(range);
    expect(query).toEqual({ since: range.sinceIso, until: range.untilIso });
    expect(customRangeFromQueryValues(query.since, query.until)).toEqual(range);
  });

  it("keeps whole-day ranges on the compact day-key URL format", () => {
    const range = customRangeFromDayKeys("2026-11-02", "2026-11-05")!;
    expect(customRangeToQueryValues(range)).toEqual({ since: "2026-11-02", until: "2026-11-05" });
  });

  it("rejects invalid ordering and malformed query values", () => {
    expect(customRangeFromQueryValues("2026-11-09T04:45:00.000Z", "2026-11-09T01:30:00.000Z")).toBeNull();
    expect(customRangeFromQueryValues("invalid", "2026-11-09T04:45:00.000Z")).toBeNull();
  });
});

describe("#948 时区感知原语", () => {
  it("tzOffsetMs：上海 +8h、纽约 12月 -5h、6月 -4h(DST)、非法回退 UTC+8", () => {
    expect(tzOffsetMs("Asia/Shanghai", Date.parse("2026-06-15T12:00:00Z"))).toBe(8 * 3600_000);
    expect(tzOffsetMs("America/New_York", Date.parse("2026-12-06T12:00:00Z"))).toBe(-5 * 3600_000);
    expect(tzOffsetMs("America/New_York", Date.parse("2026-06-15T12:00:00Z"))).toBe(-4 * 3600_000);
    expect(tzOffsetMs("Mars/Olympus", Date.parse("2026-06-15T12:00:00Z"))).toBe(TZ_OFFSET_MS);
  });

  it("纽约 3 月春令切换日 23 小时、11 月秋令切换日 25 小时，均仍为 1 个自然日（稳定日键）", () => {
    const spring1 = dayKeyStartUtcTz("2026-03-08", "America/New_York")!;
    const spring2 = dayKeyStartUtcTz("2026-03-09", "America/New_York")!;
    expect(spring2 - spring1).toBe(23 * 3600_000);
    const fall1 = dayKeyStartUtcTz("2026-11-01", "America/New_York")!;
    const fall2 = dayKeyStartUtcTz("2026-11-02", "America/New_York")!;
    expect(fall2 - fall1).toBe(25 * 3600_000);
    // 切换日正午仍归当日键（roundtrip 稳定）
    expect(isoToDayKeyTz(new Date(fall1 + 12 * 3600_000).toISOString(), "America/New_York")).toBe("2026-11-01");
  });

  it("纽约本地 00:00 边界：12月 -5h(05:00Z)，6月 -4h(04:00Z)", () => {
    expect(new Date(dayKeyStartUtcTz("2026-12-06", "America/New_York")!).toISOString()).toBe(
      "2026-12-06T05:00:00.000Z",
    );
    expect(new Date(dayKeyStartUtcTz("2026-06-15", "America/New_York")!).toISOString()).toBe(
      "2026-06-15T04:00:00.000Z",
    );
  });

  it("日键编码/解码 roundtrip：ISO→日键→00:00 直 -> 同日键", () => {
    const iso = "2026-06-15T10:00:00.000Z"; // 纽约同日 06:00 EDT
    const day = isoToDayKeyTz(iso, "America/New_York");
    expect(day).toBe("2026-06-15");
    expect(isoToDayKeyTz(new Date(dayKeyStartUtcTz(day, "America/New_York")!).toISOString(), "America/New_York")).toBe(
      day,
    );
    // 正常日相邻两日差 24h；dayOrdinal 在同一日内（当地时间 00:00 之后）不变
    expect(
      dayKeyStartUtcTz("2026-06-16", "America/New_York")! - dayKeyStartUtcTz("2026-06-15", "America/New_York")!,
    ).toBe(24 * 3600_000);
    expect(
      dayOrdinalTz(
        dayKeyStartUtcTz(day, "America/New_York")! + 3600_000,
        "America/New_York",
        Date.parse("2026-06-15T12:00:00Z"),
      ),
    ).toBe(
      dayOrdinalTz(dayKeyStartUtcTz(day, "America/New_York")!, "America/New_York", Date.parse("2026-06-15T12:00:00Z")),
    );
  });

  it("非法日键 → null / ISO 非法 → 空串", () => {
    expect(dayKeyStartUtcTz("2026-13-99", "America/New_York")).toBeNull();
    expect(isoToDayKeyTz("nope", "America/New_York")).toBe("");
  });
});

describe("#948 custom 区间时区感知（缺省=UTC+8 legacy 不变）", () => {
  it("缺省 zone == 既有 UTC+8 行为（字节不变）", () => {
    const r = customRangeFromDayKeys("2026-11-02", "2026-11-05")!;
    expect(r.sinceIso).toBe("2026-11-01T16:00:00.000Z"); // 2026-11-02 00:00 UTC+8
    expect(r.untilIso).toBe("2026-11-05T16:00:00.000Z"); // end+1 天
    expect(customRangeToQueryValues(r)).toEqual({ since: "2026-11-02", until: "2026-11-05" });
    expect(customRangeFromQueryValues("2026-11-02", "2026-11-05")).toEqual(r);
  });

  it("纽约 zone：日键按该时区本地 00:00 解码（12月 -5h）", () => {
    const r = customRangeFromDayKeys("2026-12-06", "2026-12-08", "America/New_York")!;
    expect(r.sinceIso).toBe("2026-12-06T05:00:00.000Z");
    expect(r.untilIso).toBe("2026-12-09T05:00:00.000Z"); // end+1 天本地 00:00
  });

  it("纽约 DST 跨 11 月切换日：区间长度含 25h 自然日仍 1 天且 roundtrip 稳定", () => {
    const r = customRangeFromDayKeys("2026-10-31", "2026-11-02", "America/New_York")!;
    expect(r.sinceIso).toBe("2026-10-31T04:00:00.000Z"); // EDT -4
    expect(r.untilIso).toBe("2026-11-03T05:00:00.000Z"); // EST -5
    // 编码回日键 → roundtrip 稳定
    const enc = customRangeToQueryValues(r, "America/New_York");
    expect(enc).toEqual({ since: "2026-10-31", until: "2026-11-02" });
    expect(customRangeFromDayKeys(enc.since, enc.until, "America/New_York")).toEqual(r);
  });

  it("自定义小时级区间（非整天）在 zone 下仍编码为 ISO 不压缩为日键", () => {
    const r = { sinceIso: "2026-12-06T05:30:00.000Z", untilIso: "2026-12-06T09:00:00.000Z" };
    expect(customRangeToQueryValues(r, "America/New_York").since).toContain("T");
  });
});
