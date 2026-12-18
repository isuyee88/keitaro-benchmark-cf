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
import { MANTINE_THEME, tcButtonVars, tcInputVars, tcSwitchVars } from "./mantine-theme";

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

// #1543：焦点环 / danger / success 与 Mantine filled 的真实 CSS 解析验收。
// 这些断言只读 styles.css 的实际声明，而不是 theme.ts 常量，避免 CSS/TS 双源漂移。

describe("#1543 读 styles.css：焦点环 4 主题 × 3 accent 对 surface / bg ≥3", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} --tc-focus-ring ≥3（图形门）`, () => {
        const ring = effectiveToken(blocks, theme, accent, "--tc-focus-ring");
        const surface = effectiveToken(blocks, theme, accent, "--tc-surface");
        const bg = effectiveToken(blocks, theme, accent, "--tc-bg");
        expect(ring, `${theme}/${accent} --tc-focus-ring 应从 styles.css 解析`).toBeDefined();
        expect(surface, `${theme}/${accent} --tc-surface 应从 styles.css 解析`).toBeDefined();
        expect(bg, `${theme}/${accent} --tc-bg 应从 styles.css 解析`).toBeDefined();
        expect(contrastRatio(ring!, surface!), `${theme}/${accent} focus-ring on surface`).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(ring!, bg!), `${theme}/${accent} focus-ring on bg`).toBeGreaterThanOrEqual(3);
      });
    }
  }

  it("负例守卫：修复前的 #64b5f6 浅色焦点环在白/soft 底 <3", () => {
    expect(contrastRatio("#64b5f6", "#ffffff")).toBeLessThan(3);
    expect(contrastRatio("#64b5f6", "#ececef")).toBeLessThan(3);
  });

  it(":focus-visible 规则统一消费 --tc-focus-ring（含表头排序与拖拽手柄）", () => {
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...noComments.matchAll(/:focus-visible\s*\{([^}]*)\}/g)].map((m) => m[1]);
    expect(rules.length, "styles.css 应至少有全局 + 排序表头 + 拖拽手柄三处 focus-visible").toBeGreaterThanOrEqual(3);
    for (const body of rules) {
      expect(body).toContain("var(--tc-focus-ring)");
      expect(body).not.toContain("var(--tc-accent");
    }
  });
});

describe("#1543 读 styles.css：danger / success 状态文本 4 主题 × 3 accent ≥4.5", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} danger-accent / neg / success-strong ≥4.5`, () => {
        const dangerAccent = effectiveToken(blocks, theme, accent, "--tc-danger-accent")!;
        const dangerBg = effectiveToken(blocks, theme, accent, "--tc-danger-bg")!;
        const dangerFilled = effectiveToken(blocks, theme, accent, "--tc-danger-filled")!;
        const onDanger = effectiveToken(blocks, theme, accent, "--tc-on-danger")!;
        const neg = effectiveToken(blocks, theme, accent, "--tc-neg")!;
        const successStrong = effectiveToken(blocks, theme, accent, "--tc-success-strong")!;
        const surface = effectiveToken(blocks, theme, accent, "--tc-surface")!;

        // 危险按钮文本 on danger-bg；Archive/Import 里的 danger 文本 on surface。
        expect(
          contrastRatio(dangerAccent, dangerBg),
          `${theme}/${accent} danger-accent on danger-bg`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(dangerAccent, surface),
          `${theme}/${accent} danger-accent on surface`,
        ).toBeGreaterThanOrEqual(4.5);
        // CampaignLists 校验错误 / Logs 失败文本。
        expect(contrastRatio(neg, dangerBg), `${theme}/${accent} neg on danger-bg`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(neg, surface), `${theme}/${accent} neg on surface`).toBeGreaterThanOrEqual(4.5);
        // Logs 成功/重试状态文本（填充色 --tc-success 不能承载文本）。
        expect(
          contrastRatio(successStrong, surface),
          `${theme}/${accent} success-strong on surface`,
        ).toBeGreaterThanOrEqual(4.5);
        // Mantine danger filled（ConfirmDialog 危险确认）。
        expect(
          contrastRatio(onDanger, dangerFilled),
          `${theme}/${accent} on-danger on danger-filled`,
        ).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("负例守卫：修复前的 danger-accent #e24b71 与 success 填充色 #65c367 对文本 <4.5", () => {
    expect(contrastRatio("#e24b71", "#fef2f2")).toBeLessThan(4.5);
    expect(contrastRatio("#e24b71", "#ffffff")).toBeLessThan(4.5);
    expect(contrastRatio("#65c367", "#ffffff")).toBeLessThan(4.5);
    expect(contrastRatio("#e53935", "#ffffff")).toBeLessThan(4.5);
  });
});

describe("#1543 Mantine filled 按钮映射到 AA 语义色（token 来自 styles.css）", () => {
  /** 把 `var(--tc-*)` 解析为 styles.css 里该主题/accent 的最终色值。 */
  function resolveToken(theme: ResolvedTheme4, accent: AccentKey, value: string | undefined, name: string): string {
    const ref = /^var\((--[\w-]+)\)$/.exec(value ?? "");
    expect(ref, `${name} 应引用 var(--tc-*)（实际: ${String(value)}）`).not.toBeNull();
    const resolved = effectiveToken(blocks, theme, accent, ref![1]);
    expect(resolved, `${theme}/${accent} ${ref![1]} 应从 styles.css 解析`).toBeDefined();
    return resolved!;
  }

  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} 默认 filled 按钮前景/背景 ≥4.5，hover/active 状态有映射`, () => {
        for (const props of [{}, { variant: "filled" }]) {
          const vars = tcButtonVars(props).root;
          expect(vars["--button-bg"], `filled props=${JSON.stringify(props)}`).toBe("var(--tc-primary)");
          expect(vars["--button-color"]).toBe("var(--tc-on-success)");
          // hover 与移动端 :active 共用 --button-hover；前景必须同步，避免 hover 退回白字。
          expect(vars["--button-hover"]).toBeDefined();
          expect(vars["--button-hover"]).toContain("var(--tc-primary)");
          expect(vars["--button-hover-color"]).toBe("var(--tc-on-success)");
          const fg = resolveToken(theme, accent, vars["--button-color"], "button color");
          const bg = resolveToken(theme, accent, vars["--button-bg"], "button background");
          expect(contrastRatio(fg, bg), `${theme}/${accent} Mantine filled fg=${fg} bg=${bg}`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
      });

      it(`${theme}/${accent} danger filled 按钮 foreground/background ≥4.5`, () => {
        const vars = tcButtonVars({ variant: "filled", color: "red" }).root;
        expect(vars["--button-bg"]).toBe("var(--tc-danger-filled)");
        expect(vars["--button-color"]).toBe("var(--tc-on-danger)");
        expect(vars["--button-hover"]).toContain("var(--tc-danger-filled)");
        expect(vars["--button-hover-color"]).toBe("var(--tc-on-danger)");
        const fg = resolveToken(theme, accent, vars["--button-color"], "danger button color");
        const bg = resolveToken(theme, accent, vars["--button-bg"], "danger button background");
        expect(contrastRatio(fg, bg), `${theme}/${accent} Mantine danger filled`).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  /** 复刻 `color-mix(in srgb, a P%, b)`：sRGB 通道按权重线性混合（与浏览器一致）。 */
  function mixHex(a: string, b: string, weightA: number): string {
    const channels = (hex: string) => {
      const body = hex.replace("#", "");
      const full = body.length === 3 ? body.replace(/(.)/g, "$1$1") : body;
      return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
    };
    const ca = channels(a);
    const cb = channels(b);
    return `#${ca
      .map((v, i) =>
        Math.round(v * weightA + cb[i] * (1 - weightA))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  }

  it("FE-P1b danger 柔和按钮 hover 文本 ≥4.5（90/10 混合）且 secondary hover ≥4.5（四主题）", () => {
    for (const theme of THEMES) {
      const soft = tcButtonVars({ variant: "light", color: "red" }).root;
      expect(soft["--button-hover"]).toBe("color-mix(in srgb, var(--tc-danger-bg) 90%, var(--tc-danger))");
      const bg = resolveToken(theme, "blue", soft["--button-bg"], "danger soft hover bg");
      const danger = resolveToken(theme, "blue", "var(--tc-danger)", "danger token");
      const fg = resolveToken(theme, "blue", soft["--button-color"], "danger soft hover fg");
      const hoverBg = mixHex(bg, danger, 0.9);
      expect(
        contrastRatio(fg, hoverBg),
        `${theme} danger soft hover fg=${fg} hoverBg=${hoverBg}`,
      ).toBeGreaterThanOrEqual(4.5);
      // 负例守卫：85/15 在 light/soft 会跌破 4.5（dark/dark-hc 贴线或达标），防止回调旧配比。
      if (theme === "light" || theme === "soft") {
        expect(
          contrastRatio(fg, mixHex(bg, danger, 0.85)),
          `${theme} 85/15 should be recorded as regression`,
        ).toBeLessThan(4.5);
      }

      const secondary = tcButtonVars({ variant: "default" }).root;
      const secFg = resolveToken(theme, "blue", secondary["--button-color"], "secondary fg");
      const secHover = resolveToken(theme, "blue", "var(--tc-active)", "secondary hover bg");
      expect(contrastRatio(secFg, secHover), `${theme} secondary hover`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("非 filled 与显式色系按钮不被覆盖（不改变无关设计）", () => {
    // FE-P1b：`variant="default"`（secondary）与 `light+red`（danger soft）已收口到 tc 令牌，
    // 映射断言见 action-intents.test.ts；这里只守卫其余 variant/color 不被覆盖。
    for (const props of [
      { variant: "outline" },
      { variant: "light" },
      { variant: "subtle" },
      { variant: "default", color: "blue" },
      { color: "blue" },
      { variant: "filled", color: "blue" },
    ]) {
      expect(tcButtonVars(props).root, `props=${JSON.stringify(props)}`).toEqual({});
    }
  });

  it("自定义 action-primary variant 保持既有 AA 映射", () => {
    const vars = tcButtonVars({ variant: "action-primary" }).root;
    expect(vars["--button-bg"]).toBe("var(--tc-primary)");
    expect(vars["--button-color"]).toBe("var(--tc-on-success)");
  });
});

describe("#1543 组件消费 AA token（源码回归守卫，e2e 另有真实渲染验收）", () => {
  const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

  it("Logs 成功/重试状态文本使用 --tc-success-strong（不再用填充色 --tc-success）", () => {
    const source =
      read("web/src/pages/maintenance/logs/logsColumns.tsx") +
      "\n" +
      read("web/src/pages/maintenance/logs/LogsModals.tsx");
    expect(source).toContain("text-[var(--tc-success-strong)]");
    expect(source).not.toContain("text-[var(--tc-success)]");
  });

  it("CampaignLists 校验错误文本使用 --tc-neg（4.23:1 的 --tc-danger 不再承载文本）", () => {
    const source = read("web/src/components/CampaignLists.tsx");
    expect(source).toContain("text-[var(--tc-neg)]");
    expect(source).not.toContain("text-[var(--tc-danger)]");
  });

  it("ColumnPicker「not captured」使用 muted token、字号 ≥12px 且走 i18n 文案", () => {
    const source = read("web/src/components/ColumnPicker.tsx");
    expect(source).toContain('className="text-xs text-[var(--tc-text-muted)]"');
    // #1549：文案由硬编码英文改为语义 key（en 渲染值仍为 not captured）。
    expect(source).toContain('t("columnPicker.notCaptured"');
    expect(source).not.toContain("text-[10px]");
  });

  it("BotSettings textarea 显式使用 surface / text token（四主题表面一致）", () => {
    const source = read("web/src/pages/settings/BotSettings.tsx");
    const textareaLine = source.split("\n").find((line) => line.includes("min-h-[77px]"));
    expect(textareaLine, "BotSettings 应存在 EntryEditor textarea").toBeDefined();
    expect(textareaLine).toContain("bg-[var(--tc-surface)]");
    expect(textareaLine).toContain("text-[var(--tc-text)]");
  });

  it("Mantine 输入 ::placeholder 映射到 --tc-text-muted（Spotlight 占位 2.07:1 → ≥4.5）", () => {
    const source = read("web/src/components/TcMantineProvider.tsx");
    // variables + light + dark 三处（scheme 选择器 specificity 高于 :root，必须同时覆盖两档）。
    const mappings = source.match(/"--mantine-color-placeholder": "var\(--tc-text-muted\)"/g) ?? [];
    expect(mappings).toHaveLength(3);
  });
});

describe("#1651 读 styles.css：表格行选中色 --tc-row-selected 4 主题 × 3 accent ≥4.5", () => {
  it("mantine-datatable 桥接块显式声明 --mantine-datatable-selection-color 与 data-selected 规则", () => {
    expect(css).toContain("--mantine-datatable-selection-color: var(--tc-row-selected);");
    expect(css).toContain("tr[data-selected] td[data-pinned]");
  });

  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme}/${accent} 选中行背景与 --tc-text / --tc-link / --tc-pos / --tc-neg / --tc-text-muted 均 ≥4.5`, () => {
        const selectedBg = effectiveToken(blocks, theme, accent, "--tc-row-selected");
        const surface = effectiveToken(blocks, theme, accent, "--tc-surface");
        const hover = effectiveToken(blocks, theme, accent, "--tc-hover");
        expect(selectedBg, `${theme}/${accent} --tc-row-selected 应从 styles.css 解析`).toBeDefined();
        expect(surface, `${theme}/${accent} --tc-surface 应从 styles.css 解析`).toBeDefined();
        expect(hover, `${theme}/${accent} --tc-hover 应从 styles.css 解析`).toBeDefined();
        expect(selectedBg).not.toBe(surface);
        expect(selectedBg).not.toBe(hover);

        for (const token of ["--tc-text", "--tc-link", "--tc-pos", "--tc-neg", "--tc-text-muted"] as const) {
          const fg = effectiveToken(blocks, theme, accent, token);
          expect(fg, `${theme}/${accent} ${token} 应从 styles.css 解析`).toBeDefined();
          expect(
            contrastRatio(fg!, selectedBg!),
            `${theme}/${accent} ${token}=${fg} on selected=${selectedBg}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }
});

describe("#1651 读 styles.css：交互控件边框 --tc-border-strong 与 Switch 开关 4 主题对比度 >= 3.0", () => {
  for (const theme of THEMES) {
    it(`${theme} --tc-border-strong 对 --tc-surface / --tc-surface-muted / --tc-bg 满足 SC 1.4.11 >= 3.0`, () => {
      const borderStrong = effectiveToken(blocks, theme, "blue", "--tc-border-strong");
      const surface = effectiveToken(blocks, theme, "blue", "--tc-surface");
      const surfaceMuted = effectiveToken(blocks, theme, "blue", "--tc-surface-muted");
      const surfaceMuted2 = effectiveToken(blocks, theme, "blue", "--tc-surface-muted2");
      const bg = effectiveToken(blocks, theme, "blue", "--tc-bg");
      expect(borderStrong, `${theme} --tc-border-strong`).toBeDefined();
      expect(surface, `${theme} --tc-surface`).toBeDefined();
      expect(surfaceMuted, `${theme} --tc-surface-muted`).toBeDefined();
      expect(surfaceMuted2, `${theme} --tc-surface-muted2`).toBeDefined();
      expect(bg, `${theme} --tc-bg`).toBeDefined();

      expect(contrastRatio(borderStrong!, surface!), `${theme} border-strong on surface`).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(borderStrong!, surfaceMuted!),
        `${theme} border-strong on surface-muted`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(borderStrong!, surfaceMuted2!),
        `${theme} border-strong on surface-muted2`,
      ).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(borderStrong!, bg!), `${theme} border-strong on bg`).toBeGreaterThanOrEqual(3);
    });

    it(`${theme} Switch 开/关态轨道与滑块对比度 >= 3.0`, () => {
      const borderStrong = effectiveToken(blocks, theme, "blue", "--tc-border-strong")!;
      const surface = effectiveToken(blocks, theme, "blue", "--tc-surface")!;
      const surfaceMuted2 = effectiveToken(blocks, theme, "blue", "--tc-surface-muted2")!;
      const primary = effectiveToken(blocks, theme, "blue", "--tc-primary")!;
      const textInvert = effectiveToken(blocks, theme, "blue", "--tc-text-invert")!;
      const onSuccess = effectiveToken(blocks, theme, "blue", "--tc-on-success")!;

      // 未选中态：轨道边框对表面及轨道底 >= 3.0；滑块与轨道边框 >= 3.0
      expect(contrastRatio(borderStrong, surface), `${theme} switch off border on surface`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(borderStrong, surfaceMuted2), `${theme} switch off border on track`).toBeGreaterThanOrEqual(
        3,
      );
      // 选中态：轨道主色 --tc-primary 与 --tc-on-success >= 4.5；--tc-primary 与 --tc-surface 区分明显
      expect(contrastRatio(onSuccess, primary), `${theme} switch on indicator on primary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(textInvert, onSuccess), `${theme} switch on thumb vs border`).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("装饰性分割线 --tc-divider 保持低对比度（与交互边框 --tc-border-strong 分离）", () => {
    const darkDivider = effectiveToken(blocks, "dark", "blue", "--tc-divider")!;
    const darkSurface = effectiveToken(blocks, "dark", "blue", "--tc-surface")!;
    const darkStrong = effectiveToken(blocks, "dark", "blue", "--tc-border-strong")!;
    expect(contrastRatio(darkDivider, darkSurface)).toBeLessThan(2);
    expect(contrastRatio(darkStrong, darkSurface)).toBeGreaterThanOrEqual(3);
  });

  it("Mantine theme 注册了 Switch / TextInput / Select 的 token 映射且不含 hex 字面量", () => {
    const comps = MANTINE_THEME.components as Record<string, { vars?: unknown }>;
    expect(typeof comps.Switch?.vars).toBe("function");
    expect(typeof comps.TextInput?.vars).toBe("function");
    expect(typeof comps.Select?.vars).toBe("function");
    expect(tcSwitchVars().root["--switch-off-bd"]).toBe("var(--tc-border-strong)");
    expect(tcSwitchVars().root["--switch-color"]).toBe("var(--tc-primary)");
    expect(tcInputVars({}).wrapper["--input-bd"]).toBe("var(--tc-border-strong)");
    expect(tcInputVars({ variant: "filled" }).wrapper).toEqual({});
  });
});
