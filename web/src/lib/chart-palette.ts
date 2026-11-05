// #59 图表色板：recharts 的 stroke/fill 是 SVG presentation attribute，不支持 var()，
// 因此系列色不走 CSS token，而是本模块按解析主题给出字面量；组件经 useChartTheme()
// 在主题切换时重渲染。light = Keitaro v11 实测基线（KPI 7 序列与 brief §9.4 逐字一致，
// 「不得退化」由 chart-palette.test.ts 字面量相等断言锁定）；dark/dark-hc = 提亮变体
// （对 surface ≥3:1 图形门，断言同上）。soft 继承 light 组。
import { useResolvedTheme, type ResolvedTheme } from "./theme";

/** DashboardChart / KpiCards 的 7 序列。顺序 = Keitaro KPI tile 顺序，不得调换。 */
export const CHART_SERIES: Record<ResolvedTheme, string[]> = {
  light: ["#417DDC", "#8B53E5", "#E24B71", "#E5BE00", "#DE6100", "#0EB0A8", "#22A4D4"],
  dark: ["#7FA8EF", "#B79BF2", "#F191AC", "#E5BE00", "#F59B4B", "#3FD6CB", "#5BC6E8"],
};

/** DimensionChart / TimeSeriesChart 的 clicks/uniques 双序列（light = 既有基线值）。 */
export const DIMENSION_SERIES: Record<ResolvedTheme, [string, string]> = {
  light: ["#2563eb", "#10b981"],
  dark: ["#60A5FA", "#34D399"],
};

/** 图表外围（网格/刻度文本/轴线）。light = DashboardChart 既有硬编码基线；dark 组按
 * tick ≥4.5:1（文本）、axisLine ≥3:1（图形）设计；网格线为装饰（light 基线 #EEEEEE 仅 ~1.3:1，
 * 基线冻结豁免；dark 取 divider 色 ≥1.2 即可）。 */
export const CHART_CHROME: Record<ResolvedTheme, { grid: string; tick: string; axisLine: string }> = {
  light: { grid: "#EEEEEE", tick: "#6D7174", axisLine: "#E0E0E0" },
  dark: { grid: "#3a3a3e", tick: "#a3a7ab", axisLine: "#75757b" },
};

/** 图表组件统一入口：主题切换（含 auto 跟随系统翻转）时触发重渲染。 */
export function useChartTheme(): ResolvedTheme {
  return useResolvedTheme();
}
