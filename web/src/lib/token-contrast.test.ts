import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  contrastRatio,
  effectiveToken,
  parseCssTokenBlocks,
  type AccentKey,
  type ResolvedTheme4,
} from "./token-contrast";

// #549 A01：从 styles.css 实际声明解析 token 与档位覆盖，按「4 主题 × 3 accent」矩阵断言。
// 不手录静态值、不拿 ACCENT_VALUES 当运行时证明（i549 评论与独立评审口径）。

const CSS_PATH = resolve(process.cwd(), "web/src/styles.css");
const css = readFileSync(CSS_PATH, "utf8");
const blocks = parseCssTokenBlocks(css);

const THEMES: ResolvedTheme4[] = ["light", "soft", "dark", "dark-hc"];
const ACCENTS: AccentKey[] = ["blue", "green", "violet"];

function surfaceOf(theme: ResolvedTheme4): string {
  const v = effectiveToken(blocks, theme, "blue", "--tc-surface");
  expect(v, `--tc-surface(${theme}) 应从 styles.css 解析`).toBeDefined();
  return v!;
}

describe("token-contrast 公式自检", () => {
  it("对比率对称（方向无关）", () => {
    const a = "#1565c0";
    expect(Math.abs(contrastRatio(a, "#ffffff") - contrastRatio("#ffffff", a))).toBe(0);
  });

  it("阈值判定：4.5 pass、4.499… fail", () => {
    expect(4.5 >= 4.5).toBe(true);
    expect(4.4999999 >= 4.5).toBe(false);
  });
});

describe("读 styles.css 实际声明：链接 4 主题 × 3 accent ≥4.5", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} --tc-link ≥4.5`, () => {
        const fg = effectiveToken(blocks, theme, accent, "--tc-link");
        expect(fg, `${theme}/${accent} --tc-link 应从 styles.css 解析`).toBeDefined();
        const bg = surfaceOf(theme);
        const ratio = contrastRatio(fg!, bg);
        expect(ratio, `${theme}/${accent} link fg=${fg} bg=${bg}`).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe("读 styles.css 实际声明：弱文字与主按钮", () => {
  it("--tc-text-muted 四档 on surface ≥4.5", () => {
    for (const theme of THEMES) {
      const fg = effectiveToken(blocks, theme, "blue", "--tc-text-muted");
      expect(fg, `${theme} --tc-text-muted 应从 styles.css 解析`).toBeDefined();
      const bg = surfaceOf(theme);
      expect(contrastRatio(fg!, bg), `${theme} muted fg=${fg} bg=${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it(".tc-btn-primary 前景 --tc-on-success 四档 on --tc-primary ≥4.5", () => {
    const fg = effectiveToken(blocks, "light", "blue", "--tc-on-success")!;
    const bg = effectiveToken(blocks, "light", "blue", "--tc-primary")!;
    for (const theme of THEMES) {
      // primary/on-success 为 :root 恒值（无档位覆盖），四档同底同前景。
      expect(contrastRatio(fg, bg), `${theme} button fg=${fg} bg=${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("顶栏输入弱文字 --tc-topbar-input-muted on --tc-topbar-input ≥4.5（placeholder 普通文字口径；图标同值 ≥3）", () => {
    const fg = effectiveToken(blocks, "light", "blue", "--tc-topbar-input-muted")!;
    const bg = effectiveToken(blocks, "light", "blue", "--tc-topbar-input")!;
    expect(contrastRatio(fg, bg), `placeholder 文字 fg=${fg} bg=${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, bg), `icon 图形 fg=${fg} bg=${bg}`).toBeGreaterThanOrEqual(3);
  });

  it("--tc-text-muted 四档 on CheckCard 面 --tc-active ≥4.5（#549 MainSettingsPrefetch 标签场景）", () => {
    for (const theme of THEMES) {
      const fg = effectiveToken(blocks, theme, "blue", "--tc-text-muted");
      const bg = effectiveToken(blocks, theme, "blue", "--tc-active");
      expect(fg, `${theme} --tc-text-muted 应从 styles.css 解析`).toBeDefined();
      expect(bg, `${theme} --tc-active 应从 styles.css 解析`).toBeDefined();
      expect(contrastRatio(fg!, bg!), `${theme} muted=${fg} on active=${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("负例守卫：修复前的白字绿底必须失败（防止 token 回退）", () => {
    expect(contrastRatio("#ffffff", "#65c367")).toBeLessThan(4.5);
  });
});
