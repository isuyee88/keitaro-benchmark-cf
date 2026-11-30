import { describe, expect, it } from "vitest";

import { CHART_SERIES } from "./chart-palette";
import { KPI_FOREGROUND } from "./kpi-card-contrast";
import { contrastRatio } from "./conditional-format.test";

// A02（#549）：KPI tile 前景按 (resolvedTheme, tileIndex) 映射替换固定白字。
// 覆盖口径（与 useChartTheme() 二值解析一致，theme.ts:52-55）：
//   light | soft  → CHART_SERIES.light + KPI_FOREGROUND.light
//   dark  | dark-hc → CHART_SERIES.dark + KPI_FOREGROUND.dark
// 即 4 个显式主题档 × 7 tile = 28 组合，全部由这两个数组对覆盖；本测试按
// “每组 7 tile 对比 ≥4.5”断言，天然覆盖 28 档。字面量相等只用于锁定映射本身。
// 组件接线（KpiCards.tsx）：label/value/delta 三行继承 article 的前景色，
// 子元素无 color 覆写（18px 值、11px 差值、14px 标签均无 text-[...] 颜色类），
// 因此每 tile 一个前景色的断言同时覆盖三行文字。

const PAIRS = 7;

// 与 chart-palette.test.ts 同一锁定来源（Keitaro v11 实测基线；「不得退化」）。
const KEITARO_SERIES = ["#417DDC", "#8B53E5", "#E24B71", "#E5BE00", "#DE6100", "#0EB0A8", "#22A4D4"] as const;
const DARK_SERIES = ["#7FA8EF", "#B79BF2", "#F191AC", "#E5BE00", "#F59B4B", "#3FD6CB", "#5BC6E8"] as const;

describe("KPI_FOREGROUND 与 CHART_SERIES 同构（顺序=Keitaro tile 顺序，不得调换）", () => {
  it("light/dark 各 7 项，下标与系列一一对应；相同前景可复用（合法，不要求组内唯一）", () => {
    expect(KPI_FOREGROUND.light).toHaveLength(PAIRS);
    expect(KPI_FOREGROUND.dark).toHaveLength(PAIRS);
  });

  it("系列色顺序/值与冻结基线一致（不改 chart palette）", () => {
    expect(CHART_SERIES.light).toEqual([...KEITARO_SERIES]);
    expect(CHART_SERIES.dark).toEqual([...DARK_SERIES]);
  });
});

describe("28 档组合前景对比 ≥4.5:1（未四舍五入；label/value/delta 共用同一前景）", () => {
  it.each([
    ["light / soft 组（soft 继承 light）", CHART_SERIES.light, KPI_FOREGROUND.light],
    ["dark / dark-hc 组（dark-hc 继承 dark）", CHART_SERIES.dark, KPI_FOREGROUND.dark],
  ] as const)("%s", (_label, series, fg) => {
    for (let i = 0; i < PAIRS; i++) {
      const ratio = contrastRatio(fg[i], series[i]);
      expect(ratio, `tile#${i + 1} fg=${fg[i]} bg=${series[i]} ratio=${ratio}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("每个前景色与其背景可互换对称（对比率不受调用方向影响）", () => {
    for (const scheme of ["light", "dark"] as const) {
      for (let i = 0; i < PAIRS; i++) {
        const a = contrastRatio(KPI_FOREGROUND[scheme][i], CHART_SERIES[scheme][i]);
        const b = contrastRatio(CHART_SERIES[scheme][i], KPI_FOREGROUND[scheme][i]);
        expect(Math.abs(a - b)).toBe(0);
      }
    }
  });
});
