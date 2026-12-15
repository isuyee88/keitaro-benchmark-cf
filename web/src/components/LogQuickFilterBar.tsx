// 日志页工具栏快捷过滤区（DateRange Presets/日历直出 + 桌面端 Mantine 9 Select 3 维快捷筛选），与 FilterDialog 共享 filters / dateRange 状态。
// #1148：Campaign/Offer 改为远程搜索（服务端 q=），替换 listAllEntities 全量目录拉取。
// #1549：工具栏文案/aria 全部走 i18n；自定义区间标签按 UTC+8 日界显示（与 DateRange 输入口径一致）。
import { useContext, useState } from "react";
import { Select, type SelectProps } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { FilterRule } from "../../../shared/table-filters";
import { useRemoteEntityOptions } from "../lib/use-remote-entity-options";
import { isoToDateTimeLocal } from "../lib/calendar";
import { rangeLabel } from "../lib/report";
import { DialogDepth, dropdownZIndex, useEscapeLayer } from "../lib/dialog-layer";
import DateRange, { type DateRangeValue } from "./DateRange";
import { Icon } from "./icons";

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

/** #1545：受控 dropdown 入栈的 Mantine Select；展开时由栈顶独占 Escape，只收起下拉。 */
function StackedSelect({ depth, ...props }: SelectProps & { depth: number }) {
  const [open, setOpen] = useState(false);
  useEscapeLayer(() => setOpen(false), open);
  return (
    <Select
      {...props}
      size="sm"
      dropdownOpened={open}
      onDropdownOpen={() => setOpen(true)}
      onDropdownClose={() => setOpen(false)}
      comboboxProps={{ zIndex: dropdownZIndex(depth) }}
    />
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
  const depth = useContext(DialogDepth);
  const campaigns = useRemoteEntityOptions("campaigns", currentEqualsValue(filters, "campaignId"));
  const offers = useRemoteEntityOptions("offers", currentEqualsValue(filters, "offerId"));

  const thirdField = scope === "clicks" ? "country" : "status";
  const thirdData = thirdQuickData(scope, t);

  return (
    <div className="hidden min-w-0 flex-1 items-center gap-2 lg:flex">
      <StackedSelect
        depth={depth}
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
        depth={depth}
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
        depth={depth}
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

export default function LogQuickFilterBar({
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
  const [dateOpen, setDateOpen] = useState(false);
  const fallback = rangeLabel("24h", "Last 24 hours");
  const triggerText = dateButtonLabel(dateRange, fallback);
  const dateRangeLabel = t("common.dateRange", { defaultValue: "Date range" });

  return (
    <div className="tc-log-quick-root flex min-w-0 flex-wrap items-center gap-2">
      <div className="relative">
        <button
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
        </button>
        {dateOpen && (
          <DateRange
            ariaLabel={dateRangeLabel}
            value={dateRange}
            onChange={(next) => onApply(filters, next)}
            onClose={() => setDateOpen(false)}
          />
        )}
      </div>
      <DesktopQuickSelects scope={scope} filters={filters} dateRange={dateRange} onApply={onApply} />
    </div>
  );
}
