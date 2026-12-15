import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { effectiveToken, parseCssTokenBlocks, type AccentKey, type ResolvedTheme4 } from "./token-contrast";

// #881（Phase 1）设计 Token 三层化 —— 零视觉回归守卫。
// 断言改变了结构分层（:root 拆 Base → Semantic → Component、Semantic 引用 Base）
// 之后，所有 --tc-* 语义 token 在「4 主题 × 3 accent」矩阵下的**最终计算 hex** 与改动前逐字一致。
// 「改动前」取自 `git show HEAD:web/src/styles.css`（本分支自 origin/main 出生、未提交时 HEAD 即原始基线）。

const root = process.cwd();
const cssPath = resolve(root, "web/src/styles.css");

function beforeCss(): string {
  return execFileSync("git", ["show", "HEAD:web/src/styles.css"], { cwd: root, encoding: "utf8" });
}

const before = beforeCss();
const after = readFileSync(cssPath, "utf8");

const blocksBefore = parseCssTokenBlocks(before);
const blocksAfter = parseCssTokenBlocks(after);

const THEMES: ResolvedTheme4[] = ["light", "soft", "dark", "dark-hc"];
const ACCENTS: AccentKey[] = ["blue", "green", "violet"];

/** 收取 styles.css 中声明的全部 --tc-* 语义 token 名（去重）。 */
function semanticTokenNames(blocks: ReturnType<typeof parseCssTokenBlocks>): string[] {
  const names = new Set<string>();
  for (const block of blocks) {
    for (const name of Object.keys(block.tokens)) {
      if (name.startsWith("--tc-")) names.add(name);
    }
  }
  return [...names];
}

const tokenNames = semanticTokenNames(blocksBefore);

// #1543：本次变更**有意**调整的对比度 token（浅色/soft 焦点环与 danger 文本），以及新增的
// danger filled 语义 token。除下列白名单外的任何 --tc-* 最终计算值变化仍视为视觉回归。
const INTENTIONAL_TOKEN_CHANGES: Record<string, Partial<Record<`${ResolvedTheme4}/${AccentKey}`, string>>> = {
  // 蓝色焦点环 #64b5f6(2.21:1) → #1e88e5；绿色 #2f9e63(soft bg 2.88:1) → 链接绿深档。
  "--tc-focus-ring": {
    "light/blue": "#1e88e5",
    "soft/blue": "#1e88e5",
    "light/green": "#15803d",
    "soft/green": "#15803d",
  },
  // 危险按钮文本 #e24b71(on #fef2f2 3.50:1) → --base-pink-700 #c2185b(5.37:1)。
  "--tc-danger-accent": {
    "light/blue": "#c2185b",
    "light/green": "#c2185b",
    "light/violet": "#c2185b",
    "soft/blue": "#c2185b",
    "soft/green": "#c2185b",
    "soft/violet": "#c2185b",
  },
};

// #1543：Mantine filled/danger 按钮的语义前景/背景组合，四档一致。
const ADDED_TOKENS: Record<string, string> = {
  "--tc-danger-filled": "#b91c1c",
  "--tc-on-danger": "#ffffff",
};

describe("#881 token-layers：零视觉回归（改动前 vs 改动后最终计算 hex 集合一致）", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      for (const name of tokenNames) {
        it(`${theme}/${accent} ${name} 计算值不变`, () => {
          const b = effectiveToken(blocksBefore, theme, accent, name);
          const a = effectiveToken(blocksAfter, theme, accent, name);
          expect(a, `${name}(${theme}/${accent}) 改动后应可解析`).toBeDefined();
          const intentional = INTENTIONAL_TOKEN_CHANGES[name]?.[`${theme}/${accent}`];
          if (intentional) {
            // #1543 有意变更：断言新值，防止白名单外的漂移或白名单值被随手改回。
            expect(a).toBe(intentional);
          } else {
            expect(a).toBe(b ?? undefined);
          }
        });
      }
    }
  }

  it("整集对比：仅允许新增 #1543 danger filled 语义 token（无其它新增/缺失）", () => {
    const namesAfter = semanticTokenNames(blocksAfter);
    // 未提交时 before=origin/main，新增集应为两个 danger token；已提交后 before=HEAD 已含它们，新增集为空。
    const added = namesAfter.filter((n) => !tokenNames.includes(n));
    expect(
      added.every((n) => Object.hasOwn(ADDED_TOKENS, n)),
      `未登记的新增 token: ${added.join(",")}`,
    ).toBe(true);
    expect(Object.keys(ADDED_TOKENS).every((n) => namesAfter.includes(n))).toBe(true);
    expect(tokenNames.filter((n) => !namesAfter.includes(n))).toEqual([]);
  });

  it("新增 danger filled 语义 token 在 4 主题 × 3 accent 下取四档一致值", () => {
    for (const theme of THEMES) {
      for (const accent of ACCENTS) {
        for (const [name, value] of Object.entries(ADDED_TOKENS)) {
          expect(effectiveToken(blocksAfter, theme, accent, name), `${theme}/${accent} ${name}`).toBe(value);
        }
      }
    }
  });
});

describe("#881 token-layers：结构分层确实建立（防止空改打回）", () => {
  it("Semantic token 引用 Base token（:root 浅色基线多数转 var(--base-…)）", () => {
    for (const name of [
      "--tc-text",
      "--tc-surface",
      "--tc-bg",
      "--tc-primary",
      "--tc-accent",
      "--tc-danger",
      "--tc-link",
    ]) {
      expect(after, `:root 应声明 ${name} 引用 Base`).toContain(`${name}: var(--base-`);
      // 关键：这些重点 token 经引用链解析后必须仍是合法 #hex。
      expect(effectiveToken(blocksAfter, "light", "blue", name)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("Base token 均为纯字面量原始值（不含 var() 引用），且被 Semantic 层引用", () => {
    const baseBlock = parseCssTokenBlocks(after)[0];
    const baseNames = Object.keys(baseBlock.tokens).filter((n) => n.startsWith("--base-"));
    expect(baseNames.length).toBeGreaterThan(10);
    for (const n of baseNames) {
      expect(baseBlock.tokens[n]).toMatch(/^#[0-9a-f]{6}$/);
    }
    // 每个被引用的 base 都应真实存在。
    for (const m of after.matchAll(/var\((--base-[\w-]+)\)/g)) {
      expect(baseNames, `${m[1]} 应已在 Base 层定义`).toContain(m[1]);
    }
  });

  it("基准缩放骨架：--mantine-scale:1 显式声明，字号走语义 token（解析值不变）", () => {
    expect(after).toContain("--mantine-scale: 1;");
    expect(after).toContain("--tc-font-sm: 14px;");
    expect(after).toContain("--tc-font-md: 13px;");
    expect(after).toContain("--tc-font-base: 16px;");
    // .tc-* 规则与 body 改引用语义字号 token，不再散落 14px/13px 字面量。
    expect(after).toContain("font-size: var(--tc-font-sm);");
    expect(after).toContain("font-size: var(--tc-font-md);");
    expect(after).toContain("font-size: var(--tc-font-base);");
    // 且 Font token 解析出的仍是原数字（16/14/13px），不改变任何字号。
    expect(after).toContain("--tc-font-base: 16px;");
  });

  it("保留 prefers-reduced-motion 现状（不入新的动效语义 token）", () => {
    expect(after).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
