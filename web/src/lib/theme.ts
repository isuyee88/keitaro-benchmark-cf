// #57：主题模式（auto=跟随系统 / light / dark）。
// 存储键 tc-theme 与 index.html 的首帧内联脚本约定一致：缺省或非法值 = auto。
export type ThemeMode = "auto" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const KEY = "tc-theme";

const darkMql =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

export function loadThemeMode(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "auto";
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
  if (mode !== "auto") return mode;
  return systemPrefersDark() ? "dark" : "light";
}

/** 把解析结果写到 <html data-theme>（styles.css 的 [data-theme=dark] 只换 token）。 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolvedTheme(mode);
  document.documentElement.dataset.theme = resolved;
  return resolved;
}

/** 跟随系统色变化（仅 auto 模式使用）；返回取消监听函数。 */
export function watchSystemDark(onChange: (dark: boolean) => void): () => void {
  if (!darkMql) return () => {};
  const handler = (e: MediaQueryListEvent) => onChange(e.matches);
  darkMql.addEventListener("change", handler);
  return () => darkMql.removeEventListener("change", handler);
}
