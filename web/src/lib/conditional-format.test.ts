import { describe, expect, it } from "vitest";

import { toneOf, trendGlyph } from "./conditional-format";

// #54 验收：红/绿 token 在白底与行 hover 底上均须 ≥4.5:1（WCAG AA 文本）。
// #57 增补暗色档。色值与 styles.css 的 :root / [data-theme=dark] 的 --tc-pos/--tc-neg/--tc-hover 保持同步。

const WHITE = "#ffffff";
const HOVER = "#fff1ce"; // 明色 --tc-hover
const POS = "#166534"; // 明色 --tc-pos（绿，tailwind green-800）
const NEG = "#b91c1c"; // 明色 --tc-neg（红，tailwind red-700）
const DARK_SURFACE = "#232326"; // 暗色 --tc-surface
const DARK_HOVER = "#3e3527"; // 暗色 --tc-hover（琥珀深档）
const POS_DARK = "#4ade80"; // 暗色 --tc-pos
const NEG_DARK = "#fb8a8a"; // 暗色 --tc-neg
const SOFT_SURFACE = "#f7f7f9"; // soft --tc-surface（#58）
const SOFT_HOVER = "#f3e8cd"; // soft --tc-hover（#58）
const HC_SURFACE = "#0d0d0f"; // dark-hc --tc-surface（#58）
const HC_HOVER = "#453a26"; // dark-hc --tc-hover（#58）
const POS_HC = "#86efac"; // dark-hc --tc-pos
const NEG_HC = "#fca5a5"; // dark-hc --tc-neg

function srgbChannel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const n = hex.replace("#", "");
  const r = srgbChannel(parseInt(n.slice(0, 2), 16));
  const g = srgbChannel(parseInt(n.slice(2, 4), 16));
  const b = srgbChannel(parseInt(n.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("toneOf", () => {
  it("正/负/零分档", () => {
    expect(toneOf(12.5)).toBe("pos");
    expect(toneOf(-0.01)).toBe("neg");
    expect(toneOf(0)).toBe("zero");
  });

  it("边界：null/undefined/NaN/Infinity → zero（不染色）", () => {
    expect(toneOf(null)).toBe("zero");
    expect(toneOf(undefined)).toBe("zero");
    expect(toneOf(Number.NaN)).toBe("zero");
    expect(toneOf(Number.POSITIVE_INFINITY)).toBe("zero");
    expect(toneOf(Number.NEGATIVE_INFINITY)).toBe("zero");
  });
});

describe("trendGlyph", () => {
  it("pos→▲ neg→▼ zero→空（非色通道）", () => {
    expect(trendGlyph("pos")).toBe("▲");
    expect(trendGlyph("neg")).toBe("▼");
    expect(trendGlyph("zero")).toBe("");
  });
});

describe("对比度断言（明色主题）", () => {
  it("pos/neg 文本在白底与 hover 底均 ≥4.5:1", () => {
    for (const bg of [WHITE, HOVER]) {
      expect(contrastRatio(POS, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(NEG, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("表头文本 #333333 on #fafafa ≥4.5:1；正文 #212121 on #ffffff ≥4.5:1", () => {
    expect(contrastRatio("#333333", "#fafafa")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#212121", "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("对比度断言（暗色主题，#57）", () => {
  it("pos/neg 文本在暗色底与暗色 hover 底均 ≥4.5:1", () => {
    for (const bg of [DARK_SURFACE, DARK_HOVER]) {
      expect(contrastRatio(POS_DARK, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(NEG_DARK, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("暗色正文 #e6e6e9 / 次要 #a3a7ab on #232326 ≥4.5:1", () => {
    expect(contrastRatio("#e6e6e9", "#232326")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#a3a7ab", "#232326")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("对比度断言（柔和浅色档 soft，#58）", () => {
  it("pos/neg 文本在 soft surface 与 hover 底均 ≥4.5:1", () => {
    for (const bg of [SOFT_SURFACE, SOFT_HOVER]) {
      expect(contrastRatio(POS, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(NEG, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("正文 #2a2a2e / 次要 #6d7174 on #f7f7f9 ≥4.5:1（muted 禁用 #7a7e83，仅 3.97:1）", () => {
    expect(contrastRatio("#2a2a2e", SOFT_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#6d7174", SOFT_SURFACE)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("对比度断言（高对比深色档 dark-hc，#58）", () => {
  it("pos/neg 文本在 hc surface 与 hover 底均 ≥4.5:1", () => {
    for (const bg of [HC_SURFACE, HC_HOVER]) {
      expect(contrastRatio(POS_HC, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(NEG_HC, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("正文 #f2f2f4 / 次要 #c9cdd1 on #0d0d0f ≥4.5:1", () => {
    expect(contrastRatio("#f2f2f4", HC_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#c9cdd1", HC_SURFACE)).toBeGreaterThanOrEqual(4.5);
  });
});
