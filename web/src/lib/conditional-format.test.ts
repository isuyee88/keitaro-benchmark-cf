import { describe, expect, it } from "vitest";

import { toneOf, trendGlyph } from "./conditional-format";

// #54 验收：红/绿 token 在白底与行 hover 底上均须 ≥4.5:1（WCAG AA 文本）。
// 色值与 styles.css 的 .tc-pos/.tc-neg 及 tbody tr:hover 保持同步。

const WHITE = "#ffffff";
const HOVER = "#fff1ce"; // .tc-table tbody tr:hover
const POS = "#166534"; // .tc-pos（绿，tailwind green-800）
const NEG = "#b91c1c"; // .tc-neg（红，tailwind red-700）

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

describe("对比度断言（明色主题；暗色待 Track C 主题层后补）", () => {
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
