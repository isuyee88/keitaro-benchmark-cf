import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { ACCENT_VALUES, type AccentKey } from "./theme";
import { effectiveToken, parseCssTokenBlocks, type ResolvedTheme4 } from "./token-contrast";

// #1148「颜色只有一处定义」守卫。
// 主题单一真源 = styles.css 的 --tc-* 声明块（4 主题档 × 3 accent）+ theme.ts 的 ACCENT_VALUES；
// 其它源码不得再保存第二份色值字面量。本文件把「等值」变成可执行断言：
// 替换后的值必须与原有字面量逐字相等（渲染结果不变），否则视为视觉回归。

const root = process.cwd();
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

const css = read("web/src/styles.css");
const blocks = parseCssTokenBlocks(css);

const THEMES: ResolvedTheme4[] = ["light", "soft", "dark", "dark-hc"];
const ACCENTS: AccentKey[] = ["blue", "green", "violet"];

/** 6/8 位或 3/4 位 hex 字面量；排除 `#1234` 这类纯数字 issue 引用（无 a-f 字母且不足 6 位）。 */
const HEX_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b/g;

function colorLiterals(source: string): string[] {
  return [...source.matchAll(HEX_LITERAL_RE)]
    .map((m) => m[0])
    .filter((h) => {
      const body = h.slice(1);
      return body.length === 6 || body.length === 8 || /[a-fA-F]/.test(body);
    });
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

describe("#1148 等值证明：--tc-text-invert 四档恒 #ffffff", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} --tc-text-invert = #ffffff`, () => {
        const v = effectiveToken(blocks, theme, accent, "--tc-text-invert");
        expect(v, `${theme}/${accent} --tc-text-invert 应从 styles.css 解析`).toBe("#ffffff");
      });
    }
  }
});

describe("#1148 datatable 分页激活文字走 token", () => {
  it("声明为 var(--tc-text-invert) 而非字面 #ffffff", () => {
    expect(css).toContain("--mantine-datatable-pagination-active-text-color: var(--tc-text-invert);");
    expect(css).not.toContain("--mantine-datatable-pagination-active-text-color: #ffffff;");
  });
});

describe("#1148 等值证明：ACCENT_VALUES.light.accent === styles.css --tc-accent", () => {
  for (const accent of ACCENTS) {
    it(`${accent} 浅色档圆点色 = --tc-accent（light）`, () => {
      const token = effectiveToken(blocks, "light", accent, "--tc-accent");
      expect(token, `--tc-accent(light/${accent}) 应从 styles.css 解析`).toBeDefined();
      expect(ACCENT_VALUES[accent].light.accent.toLowerCase()).toBe(token!.toLowerCase());
    });
  }
});

// #1543：焦点环单一真源——CSS 是运行时真源，ACCENT_VALUES 是 TS 同步值。
// soft 解析为 light 组、dark-hc 解析为 dark 组（与 theme.ts resolvedTheme 口径一致），
// 因此逐一断言四主题 × 三 accent 的 CSS 实际值与 TS 常量逐字相等，防止再次漂移。
describe("#1543 等值证明：ACCENT_VALUES.focusRing === styles.css --tc-focus-ring（四主题 × 三 accent）", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} --tc-focus-ring 与 ACCENT_VALUES 一致`, () => {
        const token = effectiveToken(blocks, theme, accent, "--tc-focus-ring");
        expect(token, `${theme}/${accent} --tc-focus-ring 应从 styles.css 解析`).toBeDefined();
        const group = theme === "light" || theme === "soft" ? "light" : "dark";
        expect(ACCENT_VALUES[accent][group].focusRing.toLowerCase()).toBe(token!.toLowerCase());
      });
    }
  }
});

// N5b：accent 主色系的 accent/link 也必须逐字同步（含 dark-hc 覆盖档）。
// blue 在 dark-hc 档有独立提亮值（#4cc3ea/#8ac2ff），其余 accent/档位继承 dark 组。
const ACCENT_FIELDS = ["accent", "link", "focusRing"] as const;
function expectedAccentToken(accent: AccentKey, theme: ResolvedTheme4, field: (typeof ACCENT_FIELDS)[number]): string {
  if (theme === "dark-hc") {
    const darkHc = ACCENT_VALUES[accent].darkHc;
    return darkHc?.[field] ?? ACCENT_VALUES[accent].dark[field];
  }
  const group = theme === "light" || theme === "soft" ? "light" : "dark";
  return ACCENT_VALUES[accent][group][field];
}

describe("#N5b 等值证明：ACCENT_VALUES accent/link/focusRing === styles.css（四主题 × 三 accent）", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} --tc-accent / --tc-link / --tc-focus-ring 与 ACCENT_VALUES 一致`, () => {
        const tokens: Record<(typeof ACCENT_FIELDS)[number], string> = {
          accent: "--tc-accent",
          link: "--tc-link",
          focusRing: "--tc-focus-ring",
        };
        for (const field of ACCENT_FIELDS) {
          const resolved = effectiveToken(blocks, theme, accent, tokens[field]);
          expect(resolved, `${theme}/${accent} ${tokens[field]} 应从 styles.css 解析`).toBeDefined();
          expect(expectedAccentToken(accent, theme, field).toLowerCase(), `${theme}/${accent} ${field}`).toBe(
            resolved!.toLowerCase(),
          );
        }
      });
    }
  }
});

describe("#1148 AppearanceSettings 不再保存第二份 accent 色值", () => {
  const source = read("web/src/pages/settings/AppearanceSettings.tsx");

  it("源码（去注释后）无 hex 颜色字面量", () => {
    expect(colorLiterals(stripComments(source))).toEqual([]);
  });

  it("色板圆点从 ACCENT_VALUES 单一真源取色", () => {
    expect(source).toContain("ACCENT_VALUES[accentKey].light.accent");
  });
});
