// PrivacySettings.tsx —— Settings → Privacy。
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { PrivacySettings as PrivacyValue } from "../../lib/settings";
import { SettingsShell } from "./SettingsShell";

export default function PrivacySettings({
  initial,
  onSave,
  saving,
  saved,
  error,
}: {
  initial: PrivacyValue;
  onSave: (v: PrivacyValue) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
}) {
  const { t } = useTranslation();
  // #84：props 变化重置草稿用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [draft, setDraft] = useState<PrivacyValue>(initial);
  const [prevInitial, setPrevInitial] = useState<PrivacyValue>(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setDraft(initial);
  }
  const dirty = draft.allowCollectingData !== initial.allowCollectingData;

  return (
    <SettingsShell
      title="Privacy"
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave(draft)}
    >
      <label className="flex cursor-pointer items-center gap-3 text-sm">
        <span className="relative inline-flex">
          <input
            type="checkbox"
            className="peer sr-only"
            checked={draft.allowCollectingData}
            onChange={(e) => setDraft({ allowCollectingData: e.target.checked })}
          />
          <span className="h-[26px] w-[48px] rounded-full bg-[var(--tc-border-strong)] transition peer-checked:bg-[var(--tc-success)]" />
          <span className="absolute left-[3px] top-[3px] h-5 w-5 rounded-full bg-[var(--tc-surface)] transition peer-checked:translate-x-[22px]" />
        </span>
        {t("privacy.allow.label")}
      </label>
      <p className="mt-6 text-sm leading-6 text-[var(--tc-text-muted)]">{t("privacy.allow.help")}</p>
      <a
        className="tc-link mt-4 inline-block"
        href="https://www.cloudflare.com/privacypolicy/"
        target="_blank"
        rel="noreferrer"
      >
        {t("privacy.learnMore")}
      </a>
      {/* #939：开关已接入点击路径——关闭即不采集点击数据（AE/判重/上下文/报表维度）；如实行事，不写「未接入」。 */}
      <p className="mt-4 text-xs text-[var(--tc-text-muted)]" data-testid="settings-runtime-note">
        {t("privacy.allow.note")}
      </p>
    </SettingsShell>
  );
}
