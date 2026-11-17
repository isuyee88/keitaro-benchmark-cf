// SystemSettings.tsx —— Settings → System。
import { useMemo, useState } from "react";

import type { SystemSettings as SystemValue } from "../../lib/settings";
import { CheckCard, CheckLine, RadioLine, SettingsRow, SettingsShell, UnitInput } from "./SettingsShell";

export default function SystemSettings({
  initial,
  onSave,
  saving,
  saved,
  error,
}: {
  initial: SystemValue;
  onSave: (v: SystemValue) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
}) {
  // #84：props 变化重置草稿用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [draft, setDraft] = useState<SystemValue>(initial);
  const [prevInitial, setPrevInitial] = useState<SystemValue>(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setDraft(initial);
  }
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const set = <K extends keyof SystemValue>(key: K, value: SystemValue[K]) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <SettingsShell
      title="System settings"
      help="How to work with system settings?"
      helpTopic="system"
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave(draft)}
    >
      <SettingsRow label="Audit log retention" htmlFor="settings-audit-retention" hint="Set 0 to make unlimited">
        <UnitInput
          id="settings-audit-retention"
          value={draft.auditLogRetentionDays}
          onChange={(v) => set("auditLogRetentionDays", v)}
          unit="days"
          max={3650}
        />
      </SettingsRow>

      <SettingsRow label="Expiration time for LP tokens" htmlFor="settings-lp-tokens">
        <UnitInput
          id="settings-lp-tokens"
          value={draft.lpTokenMinutes}
          onChange={(v) => set("lpTokenMinutes", v)}
          unit="minutes"
          max={100000}
        />
      </SettingsRow>

      <SettingsRow
        label="Archive retention"
        htmlFor="settings-archive-retention"
        hint="Enter 0 to store all archived entities"
      >
        <UnitInput
          id="settings-archive-retention"
          value={draft.archiveRetentionDays}
          onChange={(v) => set("archiveRetentionDays", v)}
          unit="days"
          max={3650}
        />
      </SettingsRow>

      <SettingsRow label="Report display">
        <div className="pt-[9px]">
          <RadioLine
            name="reportDisplay"
            value="tree"
            current={draft.reportDisplay}
            onChange={(v) => set("reportDisplay", v as SystemValue["reportDisplay"])}
          >
            Tree
          </RadioLine>
          <RadioLine
            name="reportDisplay"
            value="table"
            current={draft.reportDisplay}
            onChange={(v) => set("reportDisplay", v as SystemValue["reportDisplay"])}
          >
            Table
          </RadioLine>
        </div>
      </SettingsRow>

      <SettingsRow label="Report display conversion date">
        <div className="pt-[9px]">
          <RadioLine
            name="reportConversionDate"
            value="click"
            current={draft.reportConversionDate}
            onChange={(v) => set("reportConversionDate", v as SystemValue["reportConversionDate"])}
          >
            Click
          </RadioLine>
          <RadioLine
            name="reportConversionDate"
            value="conversion"
            current={draft.reportConversionDate}
            onChange={(v) => set("reportConversionDate", v as SystemValue["reportConversionDate"])}
          >
            Conversion
          </RadioLine>
        </div>
      </SettingsRow>

      <CheckCard>
        <CheckLine checked={draft.statsEnabled} onChange={(v) => set("statsEnabled", v)}>
          Enable statistics
        </CheckLine>
        <div className="mt-2 grid grid-cols-[155px_1fr] items-start">
          <label htmlFor="settings-stats-retention" className="pt-[9px] text-sm">
            Statistics data retention
          </label>
          <div>
            <UnitInput
              id="settings-stats-retention"
              value={draft.statsRetentionDays}
              onChange={(v) => set("statsRetentionDays", v)}
              unit="days"
              max={3650}
            />
            <p className="mt-1 text-xs text-[var(--tc-text-muted)]">Set 0 to make unlimited</p>
          </div>
        </div>
      </CheckCard>

      <p className="text-xs text-[var(--tc-text-muted)]">
        Audit log retention is enforced on every settings save (rows older than the limit are purged). The remaining
        retention/report display values are persisted only and not yet consumed by the stats/retention jobs (F7).
      </p>
    </SettingsShell>
  );
}
