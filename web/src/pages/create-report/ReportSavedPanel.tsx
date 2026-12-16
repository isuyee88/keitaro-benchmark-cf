/**
 * @module web/src/pages/create-report/ReportSavedPanel
 * Header action bar for CreateReport: Create trigger, SavedReportsPopover, Refresh ActionIcon, and ColumnPicker.
 */
import { ActionIcon, Button } from "@mantine/core";
import { useTranslation } from "react-i18next";

import ColumnPicker from "../../components/ColumnPicker";
import type { DateRangeValue } from "../../components/DateRange";
import SavedReportsPopover from "../../components/SavedReportsPopover";
import { Icon } from "../../components/icons";
import type { ConversionTimeBasis, GroupingDim, ReportFilters, SavedReportPreset } from "../../lib/report";

/** Props for {@link ReportSavedPanel}. */
export interface ReportSavedPanelProps {
  dims: GroupingDim[];
  filters: ReportFilters;
  dateRange: DateRangeValue;
  timeBasis: ConversionTimeBasis;
  visible: string[];
  visibleKeys: string[];
  defaultVisible: string[];
  dimensionKeys: string[];
  metricOptions: Array<{ key: string; label: string }>;
  canRefresh: boolean;
  isFetching: boolean;
  onCreate: () => void;
  onApplyPreset: (preset: SavedReportPreset) => void;
  onRefresh: () => void;
  onChangeColumns: (keys: string[]) => void;
  onReorderColumns: (order: string[]) => void;
  onResetColumns: (order: string[]) => void;
}

/**
 * Renders the CreateReport header action controls (Create, Saved Reports, Refresh, Columns).
 */
export function ReportSavedPanel({
  dims,
  filters,
  dateRange,
  timeBasis,
  visible,
  visibleKeys,
  defaultVisible,
  dimensionKeys,
  metricOptions,
  canRefresh,
  isFetching,
  onCreate,
  onApplyPreset,
  onRefresh,
  onChangeColumns,
  onReorderColumns,
  onResetColumns,
}: ReportSavedPanelProps) {
  const { t } = useTranslation();
  const titleForCreate = dims.length === 0 ? t("report.create.createDisabledTitle") : t("report.create.createTitle");

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        className="shrink-0"
        onClick={onCreate}
        disabled={dims.length === 0}
        aria-describedby={dims.length === 0 ? "create-report-create-hint" : undefined}
        title={titleForCreate}
      >
        {t("report.create.create")}
      </Button>
      {dims.length === 0 && (
        <span id="create-report-create-hint" className="sr-only">
          {t("report.create.createDisabledTitle")}
        </span>
      )}
      <SavedReportsPopover
        canSave={dims.length > 0}
        currentConfig={{
          dims,
          filters: Object.fromEntries(
            Object.entries(filters).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
          ),
          range: dateRange.kind === "preset" ? dateRange.key : null,
          since: dateRange.kind === "custom" ? dateRange.range.sinceIso : null,
          until: dateRange.kind === "custom" ? dateRange.range.untilIso : null,
          timeBasis,
          columns: visible,
        }}
        onApply={onApplyPreset}
      />
      <ActionIcon
        type="button"
        variant="default"
        size="input-sm"
        aria-label={t("report.create.refresh")}
        onClick={onRefresh}
        disabled={!canRefresh || isFetching}
      >
        <Icon name="refresh" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
      </ActionIcon>
      <ColumnPicker
        columns={metricOptions}
        visible={visibleKeys}
        onChange={onChangeColumns}
        onReorder={onReorderColumns}
        onToggle={(key) =>
          onChangeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key])
        }
        onReset={() => {
          onChangeColumns(defaultVisible);
          onResetColumns([...dimensionKeys, ...defaultVisible]);
        }}
      />
    </div>
  );
}
