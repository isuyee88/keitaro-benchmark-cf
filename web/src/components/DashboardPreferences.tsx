/**
 * @module web/src/components/DashboardPreferences
 * Modal dialog for configuring visible dashboard KPI metrics, entity panels, and recent click columns.
 */
import { useState } from "react";
import { Button, Checkbox } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  DASHBOARD_PANEL_COLUMN_OPTIONS,
  DASHBOARD_PANEL_OPTIONS,
  DASHBOARD_RECENT_COLUMN_OPTIONS,
  defaultDashboardPreferences,
  type DashboardPreferences as Preferences,
} from "../lib/dashboard-state";
import { L } from "../lib/ui-label";
import { DASHBOARD_KPIS } from "./KpiCards";
import TcDetailDrawer from "./TcDetailDrawer";

function PreferenceSection<Key extends string>({
  title,
  options,
  selected,
  onChange,
}: {
  title: string;
  options: readonly { key: Key; label: string }[];
  selected: readonly Key[];
  onChange: (selected: Key[]) => void;
}) {
  return (
    <fieldset className="min-w-0 border-b border-[var(--tc-border)] pb-4">
      <legend className="mb-3 text-sm font-medium">{title}</legend>
      <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        {options.map((option) => (
          <Checkbox
            key={option.key}
            size="sm"
            label={option.label}
            checked={selected.includes(option.key)}
            onChange={() =>
              onChange(
                selected.includes(option.key)
                  ? selected.filter((key) => key !== option.key)
                  : [...selected, option.key],
              )
            }
          />
        ))}
      </div>
    </fieldset>
  );
}

function DashboardPreferencesFooter({
  onReset,
  onClose,
  onApply,
}: {
  onReset: () => void;
  onClose: () => void;
  onApply: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button type="button" variant="default" size="xs" className="mr-auto" onClick={onReset}>
        {t("common.resetToDefault", { defaultValue: "Restore to default" })}
      </Button>
      <Button type="button" variant="default" size="xs" onClick={onClose}>
        {t("common.cancel", { defaultValue: "Cancel" })}
      </Button>
      <Button type="button" size="xs" onClick={onApply}>
        {t("common.apply", { defaultValue: "Apply" })}
      </Button>
    </div>
  );
}

/** Right-side drawer for editing and applying dashboard preferences (#1644 P1). */
export default function DashboardPreferences({
  value,
  error,
  onApply,
  onClose,
}: {
  value: Preferences;
  error: string;
  onApply: (preferences: Preferences) => boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  return (
    <TcDetailDrawer
      title={t("dashboard.preferences.title", { defaultValue: "Dashboard settings" })}
      size="min(560px, calc(100vw - 1rem))"
      onClose={onClose}
      footer={
        <DashboardPreferencesFooter
          onReset={() => setDraft(defaultDashboardPreferences())}
          onClose={onClose}
          onApply={() => {
            if (onApply(draft)) onClose();
          }}
        />
      }
    >
      <div className="space-y-5">
        <PreferenceSection
          title={t("dashboard.preferences.metrics", { defaultValue: "Metrics" })}
          options={DASHBOARD_KPIS.map((metric) => ({
            key: metric.key as Preferences["metrics"][number],
            label: t(`kpi.${metric.key}`, { defaultValue: metric.label }),
          }))}
          selected={draft.metrics}
          onChange={(metrics) => setDraft((current) => ({ ...current, metrics }))}
        />
        <PreferenceSection
          title={t("dashboard.preferences.panels", { defaultValue: "Top Blocks / Entities" })}
          options={DASHBOARD_PANEL_OPTIONS.map((option) => ({ key: option.key, label: L(option.label) }))}
          selected={draft.panels}
          onChange={(panels) => setDraft((current) => ({ ...current, panels }))}
        />
        <PreferenceSection
          title={t("dashboard.preferences.panelColumns", { defaultValue: "Top Blocks / Columns" })}
          options={DASHBOARD_PANEL_COLUMN_OPTIONS.map((option) => ({
            key: option.key,
            label: L(option.label),
          }))}
          selected={draft.panelColumns}
          onChange={(panelColumns) => setDraft((current) => ({ ...current, panelColumns }))}
        />
        <PreferenceSection
          title={t("dashboard.preferences.recent", { defaultValue: "Recent Clicks" })}
          options={DASHBOARD_RECENT_COLUMN_OPTIONS.map((option) => ({ key: option.key, label: L(option.label) }))}
          selected={draft.recentColumns}
          onChange={(recentColumns) => setDraft((current) => ({ ...current, recentColumns }))}
        />
        {error && (
          <p role="alert" className="text-sm text-[var(--tc-neg)]">
            {error}
          </p>
        )}
      </div>
    </TcDetailDrawer>
  );
}
