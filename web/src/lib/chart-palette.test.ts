import { describe, expect, it } from "vitest";

import { CHART_CHROME, CHART_SERIES, DIMENSION_SERIES } from "./chart-palette";
import { contrastRatio } from "./conditional-format.test";

// #59 图表色板断言。light = Keitaro v11 实测基线（brief §9.4）：字面量相等 = 「不得退化」硬约束；
// dark/dark-hc 组按 WCAG 图形门 ≥3:1（series/axisLine）、文本门 ≥4.5:1（tick）对两档深色 surface 断言。
// 网格线为装饰元素：light 基线 #EEEEEE 冻结豁免；dark 组 ≥1.2:1 防笔误。

const KEITARO_SERIES = ["#417DDC", "#8B53E5", "#E24B71", "#E5BE00", "#DE6100", "#0EB0A8", "#22A4D4"] as const;

const DARK_SURFACE = "#232326"; // [data-theme=dark] --tc-surface
const HC_SURFACE = "#0d0d0f"; // [data-theme=dark-hc] --tc-surface

describe("CHART_SERIES：Keitaro 基线不退化（light，#59）", () => {
  it("7 序列与 Keitaro v11 实测基线逐一相等（brief §9.4）", () => {
    expect(CHART_SERIES.light).toEqual(KEITARO_SERIES);
  });

  it("序列两两可区分（categorical 无重复）", () => {
    expect(new Set(CHART_SERIES.light).size).toBe(7);
    expect(new Set(CHART_SERIES.dark).size).toBe(7);
  });
});

describe("CHART_SERIES：深色档图形对比度 ≥3:1（#59）", () => {
  it("dark 组 7 色对 dark surface 与 dark-hc surface 均 ≥3:1", () => {
    for (const bg of [DARK_SURFACE, HC_SURFACE]) {
      for (const c of CHART_SERIES.dark) {
        expect(contrastRatio(c, bg)).toBeGreaterThanOrEqual(3);
      }
    }
  });

  // light 组不做 ≥3:1 图形门断言：KPI tile 是带白色标签文本的大色块、系列线有 Legend 文本双编码
  // （WCAG 1.4.11 豁免对象），且 light = Keitaro 实测基线冻结——黄 #E5BE00 对白底仅 1.8:1 属基线
  // 固有属性，「不得退化」由字面量相等断言承担（见上文与 brief §10.2 妥协栏）。dark 组无基线
  // 约束，按 ≥3:1 设计作为质量富余。soft 档沿用 light 组（同浅色底族，同豁免口径）。
});

describe("DIMENSION_SERIES：双序列（#59）", () => {
  it("light = 既有基线字面量", () => {
    expect(DIMENSION_SERIES.light).toEqual(["#2563eb", "#10b981"]);
  });

  it("dark 组对两档深色 surface 均 ≥3:1", () => {
    for (const bg of [DARK_SURFACE, HC_SURFACE]) {
      for (const c of DIMENSION_SERIES.dark) {
        expect(contrastRatio(c, bg)).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("CHART_CHROME：网格/刻度/轴线（#59）", () => {
  it("light = DashboardChart 既有硬编码基线（冻结豁免网格低对比）", () => {
    expect(CHART_CHROME.light).toEqual({ grid: "#EEEEEE", tick: "#6D7174", axisLine: "#E0E0E0" });
  });

  it("dark 组 tick 文本对两档深色 surface ≥4.5:1", () => {
    for (const bg of [DARK_SURFACE, HC_SURFACE]) {
      expect(contrastRatio(CHART_CHROME.dark.tick, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("dark 组轴线（图形）对两档深色 surface ≥3:1；网格（装饰）≥1.2:1", () => {
    for (const bg of [DARK_SURFACE, HC_SURFACE]) {
      expect(contrastRatio(CHART_CHROME.dark.axisLine, bg)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(CHART_CHROME.dark.grid, bg)).toBeGreaterThanOrEqual(1.2);
    }
  });
});
