// AppearanceSettings.tsx —— Settings → Appearance：主题档位（#58）+ accent 主色系（#59）。
// 纯客户端偏好（localStorage tc-theme / tc-accent，同 Branding 不走服务端 settings）；主题与顶栏
// ThemeToggle 经 tc-theme-change 事件互相同步；accent 经 tc-accent-change 广播（本页即时回显）。
import { useEffect, useState } from "react";

import {
  ACCENT_CHANGE_EVENT,
  loadAccent,
  loadThemeMode,
  setAccent,
  setThemeMode,
  THEME_CHANGE_EVENT,
  type AccentKey,
  type ThemeMode,
} from "../../lib/theme";
import { RadioLine, SettingsShell, SettingsRow } from "./SettingsShell";

const PRESETS: Array<{ value: ThemeMode; label: string; hint: string }> = [
  { value: "auto", label: "跟随系统", hint: "自动匹配操作系统的浅色/深色偏好，系统切换时实时联动。" },
  { value: "light", label: "浅色", hint: "标准浅色（默认配色基线）。" },
  { value: "soft", label: "柔和浅色", hint: "更柔和的浅灰底；文本对比度与浅色一致。" },
  { value: "dark", label: "深色", hint: "标准深色档。" },
  { value: "dark-hc", label: "高对比深色", hint: "纯黑底 + 提亮文本与状态色，对比度更高。" },
];

const ACCENTS: Array<{ value: AccentKey; label: string; hint: string; swatch: string }> = [
  { value: "blue", label: "蓝（默认）", hint: "Keitaro 基线主色。", swatch: "#1d94c4" },
  { value: "green", label: "绿", hint: "冷绿主色系。", swatch: "#2f9e63" },
  { value: "violet", label: "紫", hint: "紫罗兰主色系。", swatch: "#8b5cf6" },
];

export default function AppearanceSettings() {
  const [mode, setMode] = useState<ThemeMode>(loadThemeMode);
  const [accent, setAccentState] = useState<AccentKey>(loadAccent);

  // 顶栏 ThemeToggle 等外部改动 → 本页单选同步；accent 当前仅本页可改，监听广播保持单一来源。
  useEffect(() => {
    const sync = () => {
      setMode(loadThemeMode());
      setAccentState(loadAccent());
    };
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    window.addEventListener(ACCENT_CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      window.removeEventListener(ACCENT_CHANGE_EVENT, sync);
    };
  }, []);

  return (
    <SettingsShell title="Appearance" help="Theme">
      <SettingsRow
        label="Theme"
        hint="即时生效并保存在本浏览器（localStorage），不写入服务端设置。"
      >
        <div role="radiogroup" aria-label="主题档位" data-testid="appearance-theme-group">
          {PRESETS.map((p) => (
            <div key={p.value} className="mb-3">
              <RadioLine
                name="tc-theme-mode"
                value={p.value}
                current={mode}
                onChange={(v) => {
                  const m = v as ThemeMode;
                  setThemeMode(m);
                  setMode(m);
                }}
              >
                {p.label}
              </RadioLine>
              <p className="ml-6 text-xs text-[var(--tc-text-muted)]">{p.hint}</p>
            </div>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        label="Accent"
        hint="主色系作用于链接、焦点框与选中高亮；图表系列色保持各主题固定色板。"
      >
        <div role="radiogroup" aria-label="主色系" data-testid="appearance-accent-group">
          {ACCENTS.map((a) => (
            <div key={a.value} className="mb-3">
              <RadioLine
                name="tc-accent-key"
                value={a.value}
                current={accent}
                onChange={(v) => {
                  const k = v as AccentKey;
                  setAccent(k);
                  setAccentState(k);
                }}
              >
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-3 w-3 rounded-full"
                    style={{ backgroundColor: a.swatch }}
                  />
                  {a.label}
                </span>
              </RadioLine>
              <p className="ml-6 text-xs text-[var(--tc-text-muted)]">{a.hint}</p>
            </div>
          ))}
        </div>
      </SettingsRow>
    </SettingsShell>
  );
}
