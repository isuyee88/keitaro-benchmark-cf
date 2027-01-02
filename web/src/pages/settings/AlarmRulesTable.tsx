/**
 * @module web/src/pages/settings/AlarmRulesTable
 * #1956 PR-2: Alarm rules list unified onto TcDataTable.
 */
import { Button, Switch } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import TcDataTable, { type TcDataTableColumn } from "../../components/TcDataTable";
import {
  alarmMetricLabel,
  alarmScopeLabel,
  alarmThresholdText,
  type AlarmRuleFormResolver,
} from "../../lib/alarm-rule-form";
import type { AlarmRuleDto } from "./AlarmRulesSection";

const trOf =
  (t: TFunction): AlarmRuleFormResolver =>
  (key, defaultValue, values) =>
    t(key, { defaultValue, ...(values ?? {}) });

function buildAlarmRuleColumns(
  t: TFunction,
  busy: boolean,
  onRequestDelete: (id: string) => void,
  onToggleEnabled: (rule: AlarmRuleDto, enabled: boolean) => void,
): TcDataTableColumn<AlarmRuleDto>[] {
  return [
    {
      accessor: "enabled",
      title: t("settings.alarms.enabled", { defaultValue: "Enabled" }),
      width: 80,
      render: (r) => (
        <Switch
          size="xs"
          checked={r.enabled !== false}
          disabled={busy}
          aria-label={t("settings.alarms.toggleAria", { id: r.id, defaultValue: `Enable alarm rule ${r.id}` })}
          onChange={(e) => onToggleEnabled(r, e.currentTarget.checked)}
          data-testid={`alarm-rule-enabled-${r.id}`}
        />
      ),
    },
    {
      accessor: "id",
      title: t("settings.alarms.colRule", { defaultValue: "Rule" }),
      render: (r) => (
        <span>
          <strong className="font-mono">{r.id}</strong> · {alarmScopeLabel(trOf(t), r)} ·{" "}
          {alarmMetricLabel(trOf(t), r.metric)} ({alarmThresholdText(trOf(t), r)}) ·{" "}
          {t(`settings.alarms.channel.${r.channel}`, { defaultValue: r.channel })} ·{" "}
          {t("settings.alarms.cooldownSuffix", {
            minutes: Math.round(r.cooldownMs / 60_000),
            defaultValue: `${Math.round(r.cooldownMs / 60_000)}m cooldown`,
          })}
        </span>
      ),
    },
    {
      accessor: "__actions",
      title: "",
      width: 100,
      textAlign: "right",
      render: (r) => (
        <Button
          size="xs"
          variant="default"
          disabled={busy}
          onClick={() => onRequestDelete(r.id)}
          data-testid={`alarm-rule-delete-${r.id}`}
        >
          {t("common.delete", { defaultValue: "Delete" })}
        </Button>
      ),
    },
  ];
}

export function AlarmRulesList({
  rules,
  isLoading,
  isError,
  errorMessage,
  busy,
  onRetry,
  onRequestDelete,
  onToggleEnabled,
}: {
  rules: AlarmRuleDto[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  busy: boolean;
  onRetry: () => void;
  onRequestDelete: (id: string) => void;
  onToggleEnabled: (rule: AlarmRuleDto, enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  if (isLoading) {
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("settings.alarms.loading", { defaultValue: "Loading alarm rules…" })}
      </p>
    );
  }
  if (isError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-[var(--tc-neg)]">
        <span>
          {t("settings.alarms.loadFailed", {
            message: errorMessage ?? "",
            defaultValue: `Failed to load alarm rules: ${errorMessage}`,
          })}
        </span>
        <Button size="xs" variant="default" onClick={onRetry}>
          {t("common.retry", { defaultValue: "Retry" })}
        </Button>
      </div>
    );
  }
  if (rules.length === 0) {
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("settings.alarms.empty", { defaultValue: "No alarm rules configured." })}
      </p>
    );
  }
  return (
    <TcDataTable<AlarmRuleDto>
      testId="alarm-rules-table"
      rows={rules}
      getKey={(r) => r.id}
      columns={buildAlarmRuleColumns(t, busy, onRequestDelete, onToggleEnabled)}
      emptyText={t("settings.alarms.empty", { defaultValue: "No alarm rules configured." })}
      resizableColumns
      storeColumnsKey="alarm-rules.columns.v1"
    />
  );
}
