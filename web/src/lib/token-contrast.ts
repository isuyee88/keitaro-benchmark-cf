// token-contrast.ts —— #549 A01 对比度助手：从 styles.css 实际声明解析 token 与档位覆盖，
// 供 token-contrast.test.ts 做「读真实 CSS」的验收（不手录静态值，不拿 ACCENT_VALUES 当运行时证明）。
// 公式与 web/src/lib/conditional-format.test.ts:31-48 一致（WCAG 2.x sRGB 线性化）。

export function srgbChannel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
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

/** styles.css 中的一个声明块。 */
export interface CssTokenBlock {
  /** 选择器原文（可含多个组合/逗号），如 `:root`、`[data-theme="dark"]`、`[data-theme="dark"][data-accent="green"]`。 */
  selector: string;
  tokens: Record<string, string>;
}

const BLOCK_RE = /([^{}]+)\{([^{}]*)\}/g;
// #881 三层化后，Semantic token 可引用 Base token（var(--base-…)，非 hex 字面量），
// 故声明值既可能是 hex 也可能是 var()；两者都要捕获以便 effectiveToken 解析出最终 hex。
const DECL_RE = /(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6}|var\(--[\w-]+\))/g;

/** 解析 styles.css 中声明了 CSS 变量的块（按源顺序，供覆盖解析）。
 *  剥离注释与顶层 @ 行（@import/@custom-variant 含 data-theme 字样会污染选择器）。 */
export function parseCssTokenBlocks(css: string): CssTokenBlock[] {
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    // @custom-variant 可跨行（语句以 ; 终止），先整句清除，避免杂质污染 :root 选择器。
    .replace(/@custom-variant[^;]*;/g, "")
    .replace(/@import[^;]*;/g, "")
    .split("\n")
    .filter((line) => !/^\s*@/.test(line))
    .join("\n");
  const blocks: CssTokenBlock[] = [];
  for (const m of cleaned.matchAll(BLOCK_RE)) {
    const selector = m[1].trim();
    const tokens: Record<string, string> = {};
    for (const d of m[2].matchAll(DECL_RE)) {
      // hex 字面量统一小写（原行为）；var() 引用原样保留，交给 effectiveToken 解析。
      tokens[d[1]] = d[2].startsWith("#") ? d[2].toLowerCase() : d[2];
    }
    if (Object.keys(tokens).length > 0) blocks.push({ selector, tokens });
  }
  return blocks;
}

export type ResolvedTheme4 = "light" | "soft" | "dark" | "dark-hc";
export type AccentKey = "blue" | "green" | "violet";

/** 选择器是否参与给定（主题档 × accent）组合的级联；选择器按逗号拆子选择器，任一匹配即参与。
 *  - 无 data-theme 的块（:root 基线）对所有档生效；
 *  - 无 data-accent 的块对所有 accent 生效（被具体 accent 块按源顺序覆盖）。 */
export function selectorApplies(selector: string, theme: ResolvedTheme4, accent: AccentKey): boolean {
  return selector
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => {
      const hasTheme = part.includes("data-theme");
      const themeOk =
        theme === "light"
          ? !hasTheme
          : theme === "soft"
            ? !hasTheme || part.includes('data-theme="soft"')
            : theme === "dark"
              ? !hasTheme || (part.includes('data-theme="dark"') && !part.includes('data-theme="dark-hc"'))
              : !hasTheme || part.includes('data-theme="dark-hc"');
      if (!themeOk) return false;
      const hasAccent = part.includes("data-accent");
      if (accent === "blue") return !hasAccent;
      return !hasAccent || part.includes(`data-accent="${accent}"`);
    });
}

/** 按源顺序应用覆盖，取最后一次匹配的声明（与 CSS 级联一致：块按出现次序，后者胜出）。
 *  #881：若落定值是 var(--base-…)（Semantic 引用 Base），沿引用链解析到最终 hex 再返回。 */
export function effectiveToken(
  blocks: CssTokenBlock[],
  theme: ResolvedTheme4,
  accent: AccentKey,
  name: string,
): string | undefined {
  let value: string | undefined;
  for (const block of blocks) {
    if (!selectorApplies(block.selector, theme, accent)) continue;
    if (block.tokens[name] !== undefined) value = block.tokens[name];
  }
  const seen = new Set<string>();
  while (value && value.startsWith("var(--") && !seen.has(value)) {
    seen.add(value);
    const dep = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    if (!dep) break;
    value = effectiveToken(blocks, theme, accent, dep);
  }
  return value;
}

/** 各解析档的 surface 底色（styles.css --tc-surface）。 */
export const SURFACE_NAMES: Record<ResolvedTheme4, string> = {
  light: "--tc-surface",
  soft: "--tc-surface",
  dark: "--tc-surface",
  "dark-hc": "--tc-surface",
};
