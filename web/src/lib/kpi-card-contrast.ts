// A02（#549）：Dashboard KPI tile 前景映射。
// 背景仍由 CHART_SERIES（chart-palette.ts:9-12，系列顺序与 Keitaro 基线不得调换）提供，
// 本模块只提供与之一一对应的前景色，保证每个 tile 的名称/数值/比较差值三行文字
// （KpiCards.tsx label/value/delta 共用 article 前景、无子元素 color 覆写）对比 ≥4.5:1。
// 解析与 theme.ts:52-55 一致：light|soft → "light" 组；dark|dark-hc → "dark" 组，
// 即 4 个显式主题档 × 7 tile = 28 组合由这两组数组覆盖（断言见 kpi-card-contrast.test.ts）。
// 取舍：不改品牌底色与系列色（保留现背景外观与 DashboardChart/tooltip），以每 tile
// 前景达标；数值按 WCAG 对比公式（conditional-format.test.ts 同式）计算，最低 4.7016:1。
import type { ResolvedTheme } from "./theme";

/** 前景色数组，下标与 CHART_SERIES 同序（clicks/uniques/conversions/cost/revenue/profit/roi）。 */
export const KPI_FOREGROUND: Record<ResolvedTheme, string[]> = {
  // light 组背景：#417DDC / #8B53E5 / #E24B71 / #E5BE00 / #DE6100 / #0EB0A8 / #22A4D4
  light: ["#0b0b0c", "#ffffff", "#0b0b0c", "#212121", "#0b0b0c", "#212121", "#212121"],
  // dark 组背景：#7FA8EF / #B79BF2 / #F191AC / #E5BE00 / #F59B4B / #3FD6CB / #5BC6E8
  dark: ["#0b0b0c", "#0b0b0c", "#0b0b0c", "#212121", "#0b0b0c", "#212121", "#212121"],
};
