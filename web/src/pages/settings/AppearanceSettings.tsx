// AppearanceSettings.tsx —— Settings → Appearance：主题档位（#58）+ accent 主色系（#59）。
// 纯客户端偏好（localStorage tc-theme / tc-accent，同 Branding 不走服务端 settings）；主题与顶栏
// ThemeToggle 经 tc-theme-change 事件互相同步；accent 经 tc-accent-change 广播（本页即时回显）。
// #1549：_44/_45/_46/localstorage_43 改为语义 key（appearance.variant/variantHint/primaryColor/localStorageHint）。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ACCENT_CHANGE_EVENT,
  ACCENT_VALUES,
  loadAccent,
  loadThemeMode,
  setAccent,
  setThemeMode,
  THEME_CHANGE_EVENT,
  type AccentKey,
  type ThemeMode,
} from "../../lib/theme";
import { RadioLine, SettingsShell, SettingsRow } from "./SettingsShell";

const PRESETS: readonly ThemeMode[] = ["auto", "light", "soft", "dark", "dark-hc"];
// #1148：色板圆点取 theme.ts ACCENT_VALUES 单一真源（浅色档取值与原硬编码逐字相等），
// 本页不再保存第二份 accent 色值。
const ACCENTS: readonly AccentKey[] = ["blue", "green", "violet"];

function ThemePresetOptions({ mode, onChange }: { mode: ThemeMode; onChange: (mode: ThemeMode) => void }) {
  const { t } = useTranslation();
  return (
    <>
      {PRESETS.map((preset) => (
        <div key={preset} className="mb-3">
          <RadioLine name="tc-theme-mode" value={preset} current={mode} onChange={(v) => onChange(v as ThemeMode)}>
            {t(`shell.theme.${preset}`)}
          </RadioLine>
          <p className="ml-6 text-xs text-[var(--tc-text-muted)]">{t(`appearance.hint.${preset}`)}</p>
        </div>
      ))}
    </>
  );
}

function AccentOptions({ accent, onChange }: { accent: AccentKey; onChange: (accent: AccentKey) => void }) {
  const { t } = useTranslation();
  return (
    <>
      {ACCENTS.map((accentKey) => (
        <div key={accentKey} className="mb-3">
          <RadioLine name="tc-accent-key" value={accentKey} current={accent} onChange={(v) => onChange(v as AccentKey)}>
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-3 w-3 rounded-full"
                style={{ backgroundColor: ACCENT_VALUES[accentKey].light.accent }}
              />
              {t(`appearance.accent.${accentKey}`)}
            </span>
          </RadioLine>
          <p className="ml-6 text-xs text-[var(--tc-text-muted)]">{t(`appearance.hint.${accentKey}`)}</p>
        </div>
      ))}
    </>
  );
}

export default function AppearanceSettings() {
  const { t } = useTranslation();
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

  const applyTheme = (next: ThemeMode) => {
    setThemeMode(next);
    setMode(next);
  };
  const applyAccent = (next: AccentKey) => {
    setAccent(next);
    setAccentState(next);
  };

  return (
    <SettingsShell
      pageId="appearance"
      title={t("shell.nav.Appearance")}
      help={t("appearance.theme")}
      helpTopic="appearance"
    >
      <SettingsRow
        responsive
        label={t("appearance.theme")}
        hint={t("appearance.localStorageHint", {
          defaultValue:
            "Takes effect immediately and persists in browser (localStorage), not written to server settings.",
        })}
      >
        <div
          role="radiogroup"
          aria-label={t("appearance.variant", { defaultValue: "Theme Variant" })}
          data-testid="appearance-theme-group"
        >
          <ThemePresetOptions mode={mode} onChange={applyTheme} />
        </div>
      </SettingsRow>
      <SettingsRow
        responsive
        label={t("appearance.primaryColor", { defaultValue: "Primary Color" })}
        hint={t("appearance.variantHint", {
          defaultValue:
            "Primary color applies to links, focus rings, and selection highlights; chart series colors use fixed palettes per theme.",
        })}
      >
        <div
          role="radiogroup"
          aria-label={t("appearance.primaryColor", { defaultValue: "Primary Color" })}
          data-testid="appearance-accent-group"
        >
          <AccentOptions accent={accent} onChange={applyAccent} />
        </div>
      </SettingsRow>
    </SettingsShell>
  );
}
