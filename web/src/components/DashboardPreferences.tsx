import { useState } from "react";
import {
  DASHBOARD_PANEL_COLUMN_OPTIONS,
  DASHBOARD_PANEL_OPTIONS,
  DASHBOARD_RECENT_COLUMN_OPTIONS,
  defaultDashboardPreferences,
  type DashboardPreferences as Preferences,
} from "../lib/dashboard-state";
import { DASHBOARD_KPIS } from "./KpiCards";
import Modal from "./Modal";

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
          <label key={option.key} className="flex min-w-0 items-start gap-2 py-1 text-sm">
            <input
              type="checkbox"
              className="mt-1 shrink-0"
              checked={selected.includes(option.key)}
              onChange={() =>
                onChange(
                  selected.includes(option.key)
                    ? selected.filter((key) => key !== option.key)
                    : [...selected, option.key],
                )
              }
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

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
  const [draft, setDraft] = useState(value);
  return (
    <Modal
      title="Dashboard settings"
      width={800}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className="tc-btn mr-auto" onClick={() => setDraft(defaultDashboardPreferences())}>
            Restore to default
          </button>
          <button type="button" className="tc-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="tc-btn tc-btn-primary"
            onClick={() => {
              if (onApply(draft)) onClose();
            }}
          >
            Apply
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <PreferenceSection
          title="Metrics"
          options={DASHBOARD_KPIS.map((metric) => ({
            key: metric.key as Preferences["metrics"][number],
            label: metric.label,
          }))}
          selected={draft.metrics}
          onChange={(metrics) => setDraft((current) => ({ ...current, metrics }))}
        />
        <PreferenceSection
          title="Top Blocks / Entities"
          options={DASHBOARD_PANEL_OPTIONS}
          selected={draft.panels}
          onChange={(panels) => setDraft((current) => ({ ...current, panels }))}
        />
        <PreferenceSection
          title="Top Blocks / Columns"
          options={DASHBOARD_PANEL_COLUMN_OPTIONS}
          selected={draft.panelColumns}
          onChange={(panelColumns) => setDraft((current) => ({ ...current, panelColumns }))}
        />
        <PreferenceSection
          title="Recent Clicks"
          options={DASHBOARD_RECENT_COLUMN_OPTIONS}
          selected={draft.recentColumns}
          onChange={(recentColumns) => setDraft((current) => ({ ...current, recentColumns }))}
        />
        {error && (
          <p role="alert" className="text-sm text-[var(--tc-neg)]">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
