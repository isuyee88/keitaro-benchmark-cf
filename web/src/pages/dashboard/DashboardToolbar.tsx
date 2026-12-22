/**
 * @module web/src/pages/dashboard/DashboardToolbar
 * Top header and filter/action controls for the Dashboard page using shared PageHeader and Mantine v9 primitives.
 */
import { ActionIcon, Button, NativeSelect } from "@mantine/core";
import { useTranslation } from "react-i18next";
import DateRange, { type DateRangeValue } from "../../components/DateRange";
import PageHeader from "../../components/PageHeader";
import { Icon } from "../../components/icons";
import { isoToDateTimeLocal } from "../../lib/calendar";
import type { CampaignOption } from "../../lib/dashboard-bootstrap";
import { DASHBOARD_COMPARE_FACTORS, type DashboardQueryState } from "../../lib/dashboard-state";
import { RANGES, rangeLabel } from "../../lib/report";

/**
 * Props for {@link DashboardToolbar}.
 */
export interface DashboardToolbarProps {
  campaignId: string;
  campaignOptions: CampaignOption[];
  dateValue: DateRangeValue;
  range: string;
  dateOpen: boolean;
  setDateOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  compare: DashboardQueryState["compare"];
  compareFactor: number;
  dashFetching: boolean;
  refreshPending: boolean;
  onUpdateQuery: (patch: Partial<DashboardQueryState>) => void;
  onRefresh: () => void;
  onOpenPreferences: () => void;
}

function formatDateButtonLabel(dateValue: DateRangeValue, range: string): string {
  if (dateValue.kind === "custom") {
    return `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`;
  }
  return rangeLabel(range, RANGES.find((r) => r.key === range)?.label ?? "Today");
}

function buildCampaignSelectData(
  campaignId: string,
  campaignOptions: CampaignOption[],
  allLabel: string,
  fallbackLabel: string,
) {
  const extra =
    campaignId && !campaignOptions.some((c) => c.id === campaignId)
      ? [{ value: campaignId, label: fallbackLabel }]
      : [];
  return [
    { value: "", label: allLabel },
    ...extra,
    ...campaignOptions.map((c) => ({ value: c.id, label: c.name || c.id })),
  ];
}

function DashboardDatePickerButton({
  dateValue,
  range,
  dateOpen,
  setDateOpen,
  onChange,
}: {
  dateValue: DateRangeValue;
  range: string;
  dateOpen: boolean;
  setDateOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  onChange: (value: DateRangeValue) => void;
}) {
  const { t } = useTranslation();
  const dateText = formatDateButtonLabel(dateValue, range);
  return (
    <div className="relative">
      <Button
        type="button"
        variant="default"
        aria-label={`${t("dashboard.dateRange.label")}: ${dateText}`}
        className="w-[170px] justify-between font-normal"
        classNames={{ inner: "w-full justify-between", label: "truncate" }}
        aria-expanded={dateOpen}
        rightSection={<Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />}
        onClick={() => setDateOpen((v) => !v)}
      >
        {dateText}
      </Button>
      {dateOpen && (
        <DateRange
          ariaLabel={t("dashboard.dateRange.label")}
          value={dateValue}
          onChange={onChange}
          onClose={() => setDateOpen(false)}
        />
      )}
    </div>
  );
}

function DashboardCompareControls({
  compare,
  compareFactor,
  onUpdateQuery,
}: {
  compare: DashboardQueryState["compare"];
  compareFactor: number;
  onUpdateQuery: (patch: Partial<DashboardQueryState>) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <NativeSelect
        aria-label={t("dashboard.compareRange.label")}
        className="w-[170px]"
        value={compare}
        onChange={(e) => onUpdateQuery({ compare: e.target.value as DashboardQueryState["compare"] })}
        data={[
          { value: "off", label: t("dashboard.compareRange.off") },
          { value: "prev", label: t("dashboard.compareRange.prev") },
          { value: "custom", label: t("dashboard.compareRange.custom") },
        ]}
      />
      {compare === "custom" && (
        <NativeSelect
          aria-label={t("dashboard.compareFactor.label")}
          className="w-[130px]"
          value={String(compareFactor)}
          onChange={(e) => onUpdateQuery({ compareFactor: Number(e.target.value) })}
          data={DASHBOARD_COMPARE_FACTORS.map((f) => ({
            value: String(f),
            label:
              f === 1
                ? t("dashboard.compareSameLength", { defaultValue: "Same length" })
                : t("dashboard.compareLonger", { factor: f, defaultValue: `${f}x longer` }),
          }))}
        />
      )}
    </>
  );
}

/**
 * Renders the Dashboard page title bar, campaign/date/comparison selectors, refresh, and settings actions.
 */
export function DashboardToolbar(props: DashboardToolbarProps) {
  const { t } = useTranslation();
  const campaignData = buildCampaignSelectData(
    props.campaignId,
    props.campaignOptions,
    t("dashboard.campaigns", { defaultValue: "Campaigns" }),
    t("dashboard.campaignOption", { id: props.campaignId, defaultValue: `Campaign ${props.campaignId}` }),
  );
  return (
    <PageHeader
      title={t("dashboard.title", { defaultValue: "Dashboard" })}
      className="mb-6 flex flex-wrap items-center justify-between gap-3 lg:flex-nowrap"
      titleClassName="!mb-0 shrink-0"
      actionsClassName="ml-auto flex w-full flex-wrap items-center justify-end gap-2 xl:w-auto"
      actions={
        <>
          <NativeSelect
            aria-label={t("dashboard.campaigns", { defaultValue: "Campaigns" })}
            className="w-full sm:w-[220px]"
            value={props.campaignId}
            onChange={(e) => props.onUpdateQuery({ campaignId: e.target.value })}
            data={campaignData}
          />
          <DashboardDatePickerButton
            dateValue={props.dateValue}
            range={props.range}
            dateOpen={props.dateOpen}
            setDateOpen={props.setDateOpen}
            onChange={(value) => props.onUpdateQuery({ dateValue: value })}
          />
          <DashboardCompareControls
            compare={props.compare}
            compareFactor={props.compareFactor}
            onUpdateQuery={props.onUpdateQuery}
          />
          <ActionIcon
            type="button"
            variant="default"
            size="input-sm"
            aria-label={t("dashboard.refresh.label")}
            aria-busy={props.dashFetching}
            data-testid="dashboard-refresh"
            disabled={props.refreshPending}
            onClick={props.onRefresh}
          >
            <Icon
              name="refresh"
              width={18}
              height={18}
              className={props.dashFetching ? "animate-spin text-[var(--tc-text-muted)]" : "text-[var(--tc-text-muted)]"}
            />
          </ActionIcon>
          <ActionIcon
            type="button"
            variant="default"
            size="input-sm"
            aria-label={t("dashboard.settings.label")}
            onClick={() => {
              props.setDateOpen(false);
              props.onOpenPreferences();
            }}
          >
            <Icon name="gear" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </ActionIcon>
        </>
      }
    />
  );
}
