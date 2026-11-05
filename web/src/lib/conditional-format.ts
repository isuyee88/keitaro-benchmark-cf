// #54：条件格式纯函数——盈利绿 / 亏损红 + ▲▼ 符号双通道（不以色为唯一通道）。
// 仅用于"越大越好"的货币/比率指标（revenue/profit/roi）；Cost 等中性指标不适用。

export type Tone = "pos" | "neg" | "zero";

export function toneOf(value: number | null | undefined): Tone {
  if (value == null || !Number.isFinite(value)) return "zero";
  if (value > 0) return "pos";
  if (value < 0) return "neg";
  return "zero";
}

/** sign(值) → 升降符号；zero 无符号（文字保持中性色，已有 +/- 数字前缀）。 */
export function trendGlyph(t: Tone): string {
  return t === "pos" ? "▲" : t === "neg" ? "▼" : "";
}
