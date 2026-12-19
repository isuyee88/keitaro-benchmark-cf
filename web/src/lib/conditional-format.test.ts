import { describe, expect, it } from "vitest";

import { toneOf, trendGlyph } from "./conditional-format";
import { ACCENT_VALUES } from "./theme";

// #54 验收：红/绿 token 在白底与行 hover 底上均须 ≥4.5:1（WCAG AA 文本）。
// #57 增补暗色档。色值与 styles.css 的 :root / [data-theme=dark] 的 --tc-pos/--tc-neg/--tc-hover 保持同步。
// #59 增补：danger 面板 bg、warning 文本/底、健康徽章实底点（图形 ≥3:1）、accent 三主色系全档。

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
// #59：与 styles.css 三档 token 块保持同步。
const DANGER_BG = { light: "#fef2f2", dark: "#2a1518", hc: "#2e1619" };
const WARNING_BG = { light: "#fff7e6", dark: "#39301c", hc: "#2e2718" };
const WARNING_TEXT = { light: "#8a6d3b", dark: "#d9a441", hc: "#f0b952" };
const DANGER = { light: "#e53935", dark: "#ef5350", hc: "#ff6b62" };
const SUCCESS_STRONG = { light: "#2e7d32", dark: "#6fca76", hc: "#8ce99a" };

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

describe("对比度断言（danger 告警面板，#59）", () => {
  const CASES = [
    { neg: NEG, bg: DANGER_BG.light },
    { neg: NEG_DARK, bg: DANGER_BG.dark },
    { neg: NEG_HC, bg: DANGER_BG.hc },
  ];

  it("告警文本（--tc-neg）在各档 --tc-danger-bg 面板底 ≥4.5:1", () => {
    for (const c of CASES) {
      expect(contrastRatio(c.neg, c.bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
  // 面板底 tint 与 surface 的区辨不做断言：tint 面板靠 border + 文本通道承载信息（WCAG 1.4.11
  // 不适用于着色背景），淡红/深红 tint 对 surface 低对比属设计属性而非缺陷。
});

describe("对比度断言（warning 文本/底 与 健康徽章实底点，#59）", () => {
  it("warning-text 在各档 warning-bg ≥4.5:1（banner 内文本）", () => {
    expect(contrastRatio(WARNING_TEXT.light, WARNING_BG.light)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WARNING_TEXT.dark, WARNING_BG.dark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WARNING_TEXT.hc, WARNING_BG.hc)).toBeGreaterThanOrEqual(4.5);
  });

  it("warning-text 作为独立文本在各档 surface ≥4.5:1（Dashboard 行内警告）", () => {
    expect(contrastRatio(WARNING_TEXT.light, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WARNING_TEXT.light, SOFT_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WARNING_TEXT.dark, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WARNING_TEXT.hc, HC_SURFACE)).toBeGreaterThanOrEqual(4.5);
  });

  it("健康徽章三色实底点（图形）在各档 surface ≥3:1", () => {
    const surfaces = [
      [WHITE, DANGER.light, SUCCESS_STRONG.light, WARNING_TEXT.light],
      [DARK_SURFACE, DANGER.dark, SUCCESS_STRONG.dark, WARNING_TEXT.dark],
      [HC_SURFACE, DANGER.hc, SUCCESS_STRONG.hc, WARNING_TEXT.hc],
    ] as const;
    for (const [bg, danger, success, warning] of surfaces) {
      for (const c of [danger, success, warning]) {
        expect(contrastRatio(c, bg)).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("对比度断言（accent 三主色系 × light/dark，#59）", () => {
  // 值源 = theme.ts ACCENT_VALUES（styles.css [data-accent] 块的手写值以此为准同步）。
  // link 作为文本 ≥4.5:1；accent/focus-ring 作为图形（焦点框/选中 tint/inset bar）≥3:1。
  const SURFACES: Record<"light" | "dark", string> = { light: WHITE, dark: DARK_SURFACE };

  it("每套主色系 link 在对应档 surface ≥4.5:1", () => {
    for (const key of ["blue", "green", "violet"] as const) {
      for (const theme of ["light", "dark"] as const) {
        expect(
          contrastRatio(ACCENT_VALUES[key][theme].link, SURFACES[theme]),
          `${key}/${theme} link`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("每套主色系 accent / focus-ring 在对应档 surface ≥3:1（图形门）", () => {
    for (const key of ["blue", "green", "violet"] as const) {
      for (const theme of ["light", "dark"] as const) {
        expect(
          contrastRatio(ACCENT_VALUES[key][theme].accent, SURFACES[theme]),
          `${key}/${theme} accent`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          contrastRatio(ACCENT_VALUES[key][theme].focusRing, SURFACES[theme]),
          `${key}/${theme} focusRing`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("dark-hc 档对 HC_SURFACE 达标（blue 用 darkHc 覆盖，其余继承 dark 组）", () => {
    for (const key of ["blue", "green", "violet"] as const) {
      const v = ACCENT_VALUES[key].dark;
      const hc = ACCENT_VALUES[key].darkHc;
      expect(contrastRatio(hc?.accent ?? v.accent, HC_SURFACE), `${key} dark-hc accent`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(hc?.link ?? v.link, HC_SURFACE), `${key} dark-hc link`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v.focusRing, HC_SURFACE)).toBeGreaterThanOrEqual(3);
    }
  });
});
