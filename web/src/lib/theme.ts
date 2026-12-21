// #58：主题档位（auto=跟随系统 / light=浅色 / soft=柔和浅色 / dark=深色 / dark-hc=高对比深色）。
// 存储键 tc-theme 与 index.html 的首帧内联脚本约定一致：缺省或非法值 = auto。
// soft 解析为浅色组、dark-hc 解析为深色组（ResolvedTheme 仍二值，供图标语义与系统联动）；
// data-theme 写档位名本身（styles.css 的 [data-theme=soft]/[data-theme=dark-hc] 各自换 token）。
import { useEffect, useState } from "react";

export type ThemeMode = "auto" | "light" | "soft" | "dark" | "dark-hc";
export type ResolvedTheme = "light" | "dark";

const KEY = "tc-theme";

/** 档位变更广播事件：顶栏 ThemeToggle 与设置页互相同步都走它（#58）。 */
export const THEME_CHANGE_EVENT = "tc-theme-change";

export const THEME_MODES: readonly ThemeMode[] = ["auto", "light", "soft", "dark", "dark-hc"];
const MODES = THEME_MODES;

export function isThemeMode(v: string | null): v is ThemeMode {
  return v !== null && (MODES as string[]).includes(v);
}

const darkMql =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

let unsavedThemeMode: ThemeMode | undefined;

export function loadThemeMode(): ThemeMode {
  if (unsavedThemeMode !== undefined) return unsavedThemeMode;
  try {
    const v = localStorage.getItem(KEY);
    return isThemeMode(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(KEY, mode);
    unsavedThemeMode = undefined;
  } catch {
    // 存储不可写时，当前页的主题消费者仍共享最新选择。
    unsavedThemeMode = mode;
  }
}

export function systemPrefersDark(): boolean {
  return darkMql?.matches ?? false;
}

export function resolvedTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "auto") return systemPrefersDark() ? "dark" : "light";
  return mode === "light" || mode === "soft" ? "light" : "dark";
}

/** 把档位写到 <html data-theme>（auto 解析为 light/dark；显式档写档位名以激活对应 token 块）。 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolvedTheme(mode);
  document.documentElement.dataset.theme = mode === "auto" ? resolved : mode;
  return resolved;
}

/** #58：保存 + 应用 + 广播。顶栏切换与设置页选档统一走这里，双方经事件互相同步。 */
export function setThemeMode(mode: ThemeMode): ResolvedTheme {
  saveThemeMode(mode);
  const resolved = applyTheme(mode);
  try {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: mode }));
  } catch {
    // 事件只用于组件联动，失败不影响主题生效。
  }
  return resolved;
}

/** 跟随系统色变化（仅 auto 模式使用）；返回取消监听函数。 */
export function watchSystemDark(onChange: (dark: boolean) => void): () => void {
  if (!darkMql) return () => {};
  const handler = (e: MediaQueryListEvent) => onChange(e.matches);
  darkMql.addEventListener("change", handler);
  return () => darkMql.removeEventListener("change", handler);
}

/** React 内读取当前解析主题：档位/系统色任一变化都重算（sync 幂等，非 auto 时系统监听为空转）。 */
export function useResolvedTheme(): ResolvedTheme {
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolvedTheme(loadThemeMode()));
  useEffect(() => {
    const sync = () => setResolved(resolvedTheme(loadThemeMode()));
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    const unwatch = watchSystemDark(sync);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      unwatch();
    };
  }, []);
  return resolved;
}

// ── #59 accent 主色系：blue（默认，Keitaro 基线）/ green / violet 三套可切换 ──
// 存储键 tc-accent；data-accent 写 <html>（默认 blue 不写属性，styles.css 的 [data-accent] 块按需覆盖）。
// 取值表 ACCENT_VALUES 是 styles.css [data-accent] 块的同步源（对比度断言见 conditional-format.test.ts）：
// light 档 link/accent 较基线调深（link ≥4.5:1 文本门、accent ≥3:1 图形门，#59 全检达标化）；
// dark/hc 档维持既有提亮值（blue=#58 现状，不退化）。
// #1543：focusRing 与 styles.css 的 --tc-focus-ring 逐字一致（light/soft 取 --base-blue-focus /
// 绿深档，dark/dark-hc 取 #64b5f6/#66d19e/#b39dfa），等值由 theme-single-source.test.ts 解析真实 CSS 断言。
export type AccentKey = "blue" | "green" | "violet";

export const ACCENT_CHANGE_EVENT = "tc-accent-change";

const ACCENT_STORAGE_KEY = "tc-accent";
export const ACCENT_KEYS: readonly AccentKey[] = ["blue", "green", "violet"];
const ACCENTS = ACCENT_KEYS;

export interface AccentTokenSet {
  accent: string;
  link: string;
  focusRing: string;
}

/**
 * N5b：dark-hc 档对个别 accent 有独立提亮值（blue 的 accent/link），其余继承 dark 组；
 * 未列出的字段回落到 dark 组。等值由 theme-single-source.test.ts 解析 styles.css 断言。
 */
export type AccentDarkHcOverrides = Partial<AccentTokenSet>;

export const ACCENT_VALUES: Record<
  AccentKey,
  Record<ResolvedTheme, AccentTokenSet> & { darkHc?: AccentDarkHcOverrides }
> = {
  blue: {
    light: { accent: "#1d94c4", link: "#1565c0", focusRing: "#1e88e5" },
    dark: { accent: "#3eabdb", link: "#6cb6ff", focusRing: "#64b5f6" },
    darkHc: { accent: "#4cc3ea", link: "#8ac2ff" },
  },
  green: {
    light: { accent: "#2f9e63", link: "#15803d", focusRing: "#15803d" },
    dark: { accent: "#45c07d", link: "#6ee7a0", focusRing: "#66d19e" },
  },
  violet: {
    light: { accent: "#8b5cf6", link: "#7c3aed", focusRing: "#8b5cf6" },
    dark: { accent: "#a78bfa", link: "#b39dfa", focusRing: "#b39dfa" },
  },
};

export function isAccentKey(v: string | null): v is AccentKey {
  return v !== null && (ACCENTS as string[]).includes(v);
}

export function loadAccent(): AccentKey {
  try {
    const v = localStorage.getItem(ACCENT_STORAGE_KEY);
    return isAccentKey(v) ? v : "blue";
  } catch {
    return "blue";
  }
}

/** 把主色系写到 <html data-accent>（默认 blue 移除属性 = 用 :root 基线值，首帧脚本同约定）。 */
export function applyAccent(key: AccentKey): void {
  if (key === "blue") {
    delete document.documentElement.dataset.accent;
  } else {
    document.documentElement.dataset.accent = key;
  }
}

export function setAccent(key: AccentKey): void {
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, key);
  } catch {
    // storage 不可用：本会话内仍生效，只是不持久化（同主题档策略）。
  }
  applyAccent(key);
  try {
    window.dispatchEvent(new CustomEvent(ACCENT_CHANGE_EVENT, { detail: key }));
  } catch {
    // 事件只用于组件联动，失败不影响生效。
  }
}
