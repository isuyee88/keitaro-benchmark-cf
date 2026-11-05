// #58：主题档位（auto=跟随系统 / light=浅色 / soft=柔和浅色 / dark=深色 / dark-hc=高对比深色）。
// 存储键 tc-theme 与 index.html 的首帧内联脚本约定一致：缺省或非法值 = auto。
// soft 解析为浅色组、dark-hc 解析为深色组（ResolvedTheme 仍二值，供图标语义与系统联动）；
// data-theme 写档位名本身（styles.css 的 [data-theme=soft]/[data-theme=dark-hc] 各自换 token）。
export type ThemeMode = "auto" | "light" | "soft" | "dark" | "dark-hc";
export type ResolvedTheme = "light" | "dark";

const KEY = "tc-theme";

/** 档位变更广播事件：顶栏 ThemeToggle 与设置页互相同步都走它（#58）。 */
export const THEME_CHANGE_EVENT = "tc-theme-change";

const MODES: ThemeMode[] = ["auto", "light", "soft", "dark", "dark-hc"];

export function isThemeMode(v: string | null): v is ThemeMode {
  return v !== null && (MODES as string[]).includes(v);
}

const darkMql =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

export function loadThemeMode(): ThemeMode {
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
  } catch {
    // 隐私模式等 storage 不可用：主题仍在本会话内生效，只是不持久化。
  }
}

export function systemPrefersDark(): boolean {
  return darkMql?.matches ?? false;
}

export function resolvedTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "auto") return systemPrefersDark() ? "dark" : "light";
  return mode === "soft" ? "light" : "dark";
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
