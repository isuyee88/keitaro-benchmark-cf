// PrivacySettings.tsx —— Settings → Privacy。
import { useState } from "react";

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
        Allow collecting data
      </label>
      <p className="mt-6 text-sm leading-6 text-[var(--tc-text-muted)]">
        Allow us to collect anonymous usage data to improve our product. This includes only data on how you use the
        tracker. When this is off, no data will be collected.
      </p>
      <a
        className="tc-link mt-4 inline-block"
        href="https://www.cloudflare.com/privacypolicy/"
        target="_blank"
        rel="noreferrer"
      >
        Learn more
      </a>
      {/* #499：用户语言的生效范围说明，不带里程碑/Issue 号。开关仍未接入点击路径，必须如实告知。 */}
      <p className="mt-4 text-xs text-[var(--tc-text-muted)]" data-testid="settings-runtime-note">
        This preference is saved, but it does not switch off data collection on the click path yet.
      </p>
    </SettingsShell>
  );
}
