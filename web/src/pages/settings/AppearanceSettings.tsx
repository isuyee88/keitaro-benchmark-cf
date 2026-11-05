// AppearanceSettings.tsx —— Settings → Appearance：主题档位选择（#58）。
// 纯客户端偏好（localStorage tc-theme，同 Branding 不走服务端 settings）；与顶栏 ThemeToggle
// 经 tc-theme-change 事件互相同步：本页选档 → 顶栏图标/aria 更新，顶栏点击 → 本页单选同步。
import { useEffect, useState } from "react";

import { loadThemeMode, setThemeMode, THEME_CHANGE_EVENT, type ThemeMode } from "../../lib/theme";
import { RadioLine, SettingsShell, SettingsRow } from "./SettingsShell";

const PRESETS: Array<{ value: ThemeMode; label: string; hint: string }> = [
  { value: "auto", label: "跟随系统", hint: "自动匹配操作系统的浅色/深色偏好，系统切换时实时联动。" },
  { value: "light", label: "浅色", hint: "标准浅色（默认配色基线）。" },
  { value: "soft", label: "柔和浅色", hint: "更柔和的浅灰底；文本对比度与浅色一致。" },
  { value: "dark", label: "深色", hint: "标准深色档。" },
  { value: "dark-hc", label: "高对比深色", hint: "纯黑底 + 提亮文本与状态色，对比度更高。" },
];

export default function AppearanceSettings() {
  const [mode, setMode] = useState<ThemeMode>(loadThemeMode);

  // 顶栏 ThemeToggle 等外部改动 → 本页单选同步。
  useEffect(() => {
    const sync = () => setMode(loadThemeMode());
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, sync);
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
    </SettingsShell>
  );
}
