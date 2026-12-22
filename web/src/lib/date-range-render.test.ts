// date-range-render.test.ts —— #1544：DateRange 保留快捷预设 + 按天日历 + 恢复 UTC+8 精确时间范围。
// SSR 静态渲染校验能力面仍在（AGENTS §7.1：不得以简化名义删用户可见能力）；
// 精确时间校验抽成纯函数 validateCustomRangeInputs，单测覆盖非空/先后/未来/合法写回。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import DateRange, { validateCustomRangeInputs } from "../components/DateRange";
import { customRangeFromDayKeys } from "./calendar";

vi.mock("../components/icons", () => ({ Icon: () => null }));

afterEach(() => vi.unstubAllGlobals());

function renderDateRange(
  value: Parameters<typeof DateRange>[0]["value"] = {
    kind: "custom",
    range: customRangeFromDayKeys("2026-11-01", "2026-11-05")!,
  },
) {
  vi.stubGlobal("React", { createElement });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      // env=test：禁用 Portal/Transition（SSR 无 document），让下拉内容进入静态标记。
      { env: "test" as const },
      createElement(DateRange, {
        value,
        onChange: () => {},
        onClose: () => {},
      }),
    ),
  );
}

describe("DateRange preset + custom picker surfaces", () => {
  it("renders the quick presets and the custom range hint in SSR", () => {
    const presetHtml = renderDateRange({ kind: "preset", key: "7d" });
    // 快捷预设保留（#47 range=<key> 语义）：today/yesterday/7d/30d 均在场。
    for (const label of ["Today", "Yesterday", "This week", "Last 7 days", "Last 30 days"]) {
      expect(presetHtml).toContain(label);
    }
    // 预设模式下无初始日历选区，提示用户点选区间。
    expect(presetHtml).toContain("Pick dates for a custom range");

    // custom 模式下反推 UTC+8 [startYmd, endYmd] 初始化 pick，展示已选区间状态。
    const customHtml = renderDateRange();
    expect(customHtml).toContain("Range selected");
  });

  it("restores the UTC+8 exact datetime inputs and apply action (#1544)", () => {
    const html = renderDateRange();
    expect(html).toContain("Custom start time");
    expect(html).toContain("Custom end time");
    expect(html).toContain("Apply custom range");
    expect(html).toContain("Start (UTC+8)");
    expect(html).toContain("End (UTC+8)");
    // 重新打开时把当前 custom 区间回填到 UTC+8 datetime-local（与 overlay-contract e2e 同口径）。
    expect(html).toContain('value="2026-11-01T00:00"');
    expect(html).toContain('value="2026-11-06T00:00"');
  });

  it("clamps initial customUntil to now when the custom end is in the future", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-05T04:00:00.000Z")); // UTC+8 2026-11-05 12:00
      const html = renderDateRange({
        kind: "custom",
        range: customRangeFromDayKeys("2026-11-01", "2026-11-05")!,
      });
      expect(html).toContain('value="2026-11-01T00:00"');
      expect(html).toContain('value="2026-11-05T12:00"');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("validateCustomRangeInputs", () => {
  const NOW = Date.parse("2026-11-10T04:00:00Z"); // UTC+8 本地 2026-11-10 12:00

  it("accepts a valid UTC+8 window and keeps end-exclusive ISO bounds", () => {
    const result = validateCustomRangeInputs("2026-11-09T12:05", "2026-11-09T12:25", NOW);
    expect(result.error).toBeNull();
    expect(result.range).toEqual({
      sinceIso: "2026-11-09T04:05:00.000Z",
      untilIso: "2026-11-09T04:25:00.000Z",
    });
  });

  it("rejects empty inputs and never silently applies a partial range", () => {
    expect(validateCustomRangeInputs("", "2026-11-09T12:25", NOW)).toEqual({
      range: null,
      error: "Enter both a start and end time.",
    });
    expect(validateCustomRangeInputs("2026-11-09T12:05", "", NOW)).toEqual({
      range: null,
      error: "Enter both a start and end time.",
    });
  });

  it("rejects start >= end and malformed values", () => {
    for (const [start, end] of [
      ["2026-11-09T12:25", "2026-11-09T12:25"],
      ["2026-11-09T12:25", "2026-11-09T12:05"],
      ["not-a-time", "2026-11-09T12:05"],
    ]) {
      expect(validateCustomRangeInputs(start, end, NOW).range).toBeNull();
      expect(validateCustomRangeInputs(start, end, NOW).error).toBe(
        "Enter a valid start and end time; the end must be later.",
      );
    }
  });

  it("rejects a future end time but allows the current instant as the exclusive end", () => {
    const future = validateCustomRangeInputs("2026-11-10T12:00", "2026-11-10T13:00", NOW);
    expect(future).toEqual({ range: null, error: "The end time cannot be in the future." });
    const current = validateCustomRangeInputs("2026-11-10T11:00", "2026-11-10T12:00", NOW);
    expect(current.error).toBeNull();
    expect(current.range?.untilIso).toBe("2026-11-10T04:00:00.000Z");
  });
});

describe("DateRange reopen clamping (#1618 I-03) and mobile touch target (V-04)", () => {
  it("clamps future end-exclusive untilIso to now when reopening a range ending today", () => {
    vi.useFakeTimers();
    const fakeNow = Date.parse("2026-11-10T04:00:00Z"); // UTC+8 2026-11-10 12:00
    vi.setSystemTime(fakeNow);
    try {
      const todayRange = customRangeFromDayKeys("2026-11-10", "2026-11-10")!;
      const html = renderDateRange({ kind: "custom", range: todayRange });
      expect(html).toContain('value="2026-11-10T00:00"');
      expect(html).toContain('value="2026-11-10T12:00"');
      expect(html).not.toContain('value="2026-11-11T00:00"');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DateRange DatePicker WCAG AA contrast overrides (#1841)", () => {
  it("imports DateRange.css and overrides weekend, outside, and selected day tokens", () => {
    const tsx = readFileSync(resolve(__dirname, "../components/DateRange.tsx"), "utf8");
    const css = readFileSync(resolve(__dirname, "../components/DateRange.css"), "utf8");
    expect(tsx).toContain('import "./DateRange.css";');
    expect(css).toContain(
      ".mantine-DatePicker-day[data-weekend]:not(:disabled):not([data-disabled]):not([data-selected]):not([data-outside])",
    );
    expect(css).toContain("color: var(--tc-neg);");
    expect(css).toContain(
      ".mantine-DatePicker-day[data-outside]:not(:disabled):not([data-disabled]):not([data-selected])",
    );
    expect(css).toContain("opacity: 1;");
    expect(css).toContain(".mantine-DatePicker-day[data-selected],");
    expect(css).toContain("background-color: var(--tc-primary);");
    expect(css).toContain("color: var(--tc-on-success);");
  });
});
