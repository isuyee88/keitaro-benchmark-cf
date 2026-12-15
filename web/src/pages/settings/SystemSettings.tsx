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
  effectiveArchiveRetention,
}: {
  initial: SystemValue;
  onSave: (v: SystemValue) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
  /** #499 D08：服务端只读 effective 元数据——Archive 打开时实际生效的逐字段保留值（非表单默认值）。 */
  effectiveArchiveRetention?: number | null;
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
        hint="Applied when the Archive page is opened: rows archived longer than this many days (from the saved value) are permanently deleted and cannot be restored. 0 keeps all archives."
      >
        <UnitInput
          id="settings-archive-retention"
          value={draft.archiveRetentionDays}
          onChange={(v) => set("archiveRetentionDays", v)}
          unit="days"
          max={3650}
        />
      </SettingsRow>

      {effectiveArchiveRetention !== undefined && (
        <p data-testid="archive-effective" className="mb-6 text-xs text-[var(--tc-text-muted)]">
          {effectiveArchiveRetention === null
            ? "Effective archive retention: automatic cleanup is unavailable because the stored value is invalid; archived rows are kept until a valid value is saved."
            : `Effective archive retention: ${effectiveArchiveRetention} day(s)${effectiveArchiveRetention === 0 ? " (0 keeps all)" : ""} — applied when the Archive page is opened.`}
        </p>
      )}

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
        <div className="mt-2 grid grid-cols-1 items-start gap-1 sm:grid-cols-[155px_1fr] sm:gap-0">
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
            <p className="mt-1 text-xs text-[var(--tc-text-muted)]">Saved but not applied yet</p>
          </div>
        </div>
      </CheckCard>

      {/* #499：保留真实行为说明。审计保留在“审计记录写入”时机执行；Archive 保留在“打开 Archive”时执行
          （超期行永久删除、不可恢复，0 = 保留全部）；其余项目前仅持久化，逐项照实标注（m6.4 卡 §12）。 */}
      <p className="text-xs text-[var(--tc-text-muted)]">
        Audit log retention is applied when a settings change is recorded: earlier rows are purged (0 keeps all).
        Archive retention is applied when the Archive page is opened: rows past the retention period (based on the saved
        value) are permanently deleted and cannot be restored (0 keeps all). LP token expiration, report display, report
        conversion date and statistics settings are saved but are not applied yet.
      </p>
      <p data-testid="config-propagation-sla" className="mt-2 text-xs text-[var(--tc-text-muted)]">
        Configuration propagation SLA: saved routing and settings changes take effect across edge POPs within ≤60s plus
        the configured cache TTL.
      </p>
    </SettingsShell>
  );
}
