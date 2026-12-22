/**
 * @module web/src/components/LogQuickFilterBar
 * Toolbar quick-filter controls (date range trigger + desktop Mantine Select filters) for click and conversion logs.
 */
import { useState } from "react";
import { Button, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { FilterRule } from "../../../shared/table-filters";
import { useRemoteEntityOptions } from "../lib/use-remote-entity-options";
import { isoToDateTimeLocal } from "../lib/calendar";
import { rangeLabel } from "../lib/report";
import DateRange, { type DateRangeValue } from "./DateRange";
import { Icon } from "./icons";
import StackedSelect from "./StackedSelect";

const QUICK_COUNTRIES = ["US", "GB", "CA", "DE", "FR", "AU", "BR", "IN", "JP", "SG", "NL", "ID", "TH", "VN"] as const;

function upsertEqualsFilter(filters: FilterRule[], field: string, value: string | null): FilterRule[] {
  const rest = filters.filter((f) => f.field !== field);
  return value ? [...rest, { field, operator: "EQUALS", values: [value] }] : rest;
}

function currentEqualsValue(filters: FilterRule[], field: string): string | null {
  const match = filters.find((f) => f.field === field && f.operator === "EQUALS");
  return match?.values[0] ?? null;
}

function dateButtonLabel(value: DateRangeValue, fallbackLabel: string): string {
  if (value.kind === "custom") {
    const since = isoToDateTimeLocal(value.range.sinceIso).slice(0, 10);
    const until = isoToDateTimeLocal(value.range.untilIso).slice(0, 10);
    return `${since} → ${until}`;
  }
  return rangeLabel(value.key, fallbackLabel);
}

function thirdQuickData(scope: "clicks" | "conversions", t: ReturnType<typeof useTranslation>["t"]) {
  return scope === "clicks"
    ? QUICK_COUNTRIES.map((code) => ({ value: code, label: code }))
    : [
        { value: "approved", label: t("logs.quick.approved", { defaultValue: "approved" }) },
        { value: "rejected", label: t("logs.quick.rejected", { defaultValue: "rejected" }) },
      ];
}

/**
 * Standalone DateRange trigger for ClickLog / ConversionLog right-aligned toolbar actions.
 */
export function LogDateRangeTrigger({
  dateRange,
  onChange,
}: {
  dateRange: DateRangeValue;
  onChange: (next: DateRangeValue) => void;
}) {
  const { t } = useTranslation();
  const [dateOpen, setDateOpen] = useState(false);
  const fallback = rangeLabel("24h", "Last 24 hours");
  const triggerText = dateButtonLabel(dateRange, fallback);
  const dateRangeLabel = t("common.dateRange", { defaultValue: "Date range" });

  return (
    <div className="relative">
      <UnstyledButton
        type="button"
        data-testid="log-quick-date"
        aria-label={t("logs.quick.dateAria", { text: triggerText, defaultValue: `Date range: ${triggerText}` })}
        title={triggerText}
        aria-expanded={dateOpen}
        className="tc-select tc-log-date-btn flex items-center justify-between gap-2 text-left"
        onClick={() => setDateOpen((v) => !v)}
      >
        <span className="truncate">{triggerText}</span>
        <Icon name="chevron" width={14} height={14} className="shrink-0 text-[var(--tc-text-muted)]" />
      </UnstyledButton>
      {dateOpen && (
        <DateRange
          ariaLabel={dateRangeLabel}
          value={dateRange}
          onChange={onChange}
          onClose={() => setDateOpen(false)}
        />
      )}
    </div>
  );
}

function DesktopQuickSelects({
  scope,
  filters,
  dateRange,
  onApply,
}: {
  scope: "clicks" | "conversions";
  filters: FilterRule[];
  dateRange: DateRangeValue;
  onApply: (filters: FilterRule[], dateRange: DateRangeValue) => void;
}) {
  const { t } = useTranslation();
  const campaigns = useRemoteEntityOptions("campaigns", currentEqualsValue(filters, "campaignId"));
  const offers = useRemoteEntityOptions("offers", currentEqualsValue(filters, "offerId"));

  const thirdField = scope === "clicks" ? "country" : "status";
  const thirdData = thirdQuickData(scope, t);

  return (
    <div className="hidden min-w-0 flex-1 items-center gap-2 lg:flex">
      <StackedSelect
        size="sm"
        className="tc-quick-select"
        clearable
        searchable
        aria-label={t("logs.quick.campaignAria", { defaultValue: "Quick filter campaign" })}
        data-testid="quick-filter-campaign"
        placeholder={t("logs.quick.allCampaigns", { defaultValue: "All Campaigns" })}
        data={campaigns.options}
        searchValue={campaigns.search}
        onSearchChange={campaigns.setSearch}
        filter={(input) => input.options}
        loading={campaigns.isFetching}
        value={currentEqualsValue(filters, "campaignId")}
        onChange={(val) => onApply(upsertEqualsFilter(filters, "campaignId", val), dateRange)}
      />
      <StackedSelect
        size="sm"
        className="tc-quick-select"
        clearable
        searchable
        aria-label={t("logs.quick.offerAria", { defaultValue: "Quick filter offer" })}
        data-testid="quick-filter-offer"
        placeholder={t("logs.quick.allOffers", { defaultValue: "All Offers" })}
        data={offers.options}
        searchValue={offers.search}
        onSearchChange={offers.setSearch}
        filter={(input) => input.options}
        loading={offers.isFetching}
        value={currentEqualsValue(filters, "offerId")}
        onChange={(val) => onApply(upsertEqualsFilter(filters, "offerId", val), dateRange)}
      />
      <StackedSelect
        size="sm"
        className="tc-quick-select tc-quick-select-sm"
        clearable
        searchable={scope === "clicks"}
        aria-label={
          scope === "clicks"
            ? t("logs.quick.countryAria", { defaultValue: "Quick filter country" })
            : t("logs.quick.statusAria", { defaultValue: "Quick filter status" })
        }
        data-testid={scope === "clicks" ? "quick-filter-country" : "quick-filter-status"}
        placeholder={
          scope === "clicks"
            ? t("logs.quick.allCountries", { defaultValue: "All Countries" })
            : t("logs.quick.allStatuses", { defaultValue: "All Statuses" })
        }
        data={thirdData}
        value={currentEqualsValue(filters, thirdField)}
        onChange={(val) => onApply(upsertEqualsFilter(filters, thirdField, val), dateRange)}
      />
    </div>
  );
}

/**
 * Renders the quick date-range selector and 3-dimension quick filter bar for ClickLog / ConversionLog.
 */
export default function LogQuickFilterBar({
  scope,
  filters,
  dateRange,
  onApply,
  showDate = true,
}: {
  scope: "clicks" | "conversions";
  filters: FilterRule[];
  dateRange: DateRangeValue;
  onApply: (filters: FilterRule[], dateRange: DateRangeValue) => void;
  showDate?: boolean;
}) {
  const { t } = useTranslation();

  return (
    <div className="tc-log-quick-root flex min-w-0 flex-wrap items-center gap-2">
      {showDate && <LogDateRangeTrigger dateRange={dateRange} onChange={(next) => onApply(filters, next)} />}
      <DesktopQuickSelects scope={scope} filters={filters} dateRange={dateRange} onApply={onApply} />
      {filters.length > 0 && (
        <Button
          type="button"
          variant="subtle"
          size="compact-xs"
          color="gray"
          className="shrink-0"
          data-testid="quick-filter-clear"
          aria-label={t("logs.quick.clearAria", { defaultValue: "Clear active filters" })}
          onClick={() => onApply([], dateRange)}
        >
          {t("logs.quick.clear", { count: filters.length, defaultValue: `Clear (${filters.length})` })}
        </Button>
      )}
    </div>
  );
}
