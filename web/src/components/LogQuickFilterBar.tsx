// 日志页工具栏快捷过滤区（DateRange Presets/日历直出 + 桌面端 Mantine 9 Select 3 维快捷筛选），与 FilterDialog 共享 filters / dateRange 状态。
import { useState } from "react";
import { Select } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { FilterRule } from "../../../shared/table-filters";
import { listAllEntities } from "../lib/entities";
import { RANGES } from "../lib/report";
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

function dateButtonLabel(value: DateRangeValue): string {
  if (value.kind === "custom") {
    return `${value.range.sinceIso.slice(0, 10)} → ${value.range.untilIso.slice(0, 10)}`;
  }
  return RANGES.find((r) => r.key === value.key)?.label ?? "Last 24 hours";
}

function toOpts(rows?: Array<Record<string, unknown>>) {
  return (rows ?? []).map((row) => ({ value: String(row.id), label: String(row.name ?? row.id) }));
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
  const [loadEntities, setLoadEntities] = useState(false);
  const campaignsQ = useQuery({
    queryKey: ["quick-filter-entities", "campaigns"],
    queryFn: () => listAllEntities("campaigns"),
    enabled: loadEntities,
    staleTime: 60_000,
  });
  const offersQ = useQuery({
    queryKey: ["quick-filter-entities", "offers"],
    queryFn: () => listAllEntities("offers"),
    enabled: loadEntities,
    staleTime: 60_000,
  });

  const thirdField = scope === "clicks" ? "country" : "status";
  const thirdData =
    scope === "clicks"
      ? QUICK_COUNTRIES.map((code) => ({ value: code, label: code }))
      : [
          { value: "approved", label: "approved" },
          { value: "rejected", label: "rejected" },
        ];

  return (
    <div
      className="hidden items-center gap-2 md:flex"
      onFocus={() => setLoadEntities(true)}
      onPointerDown={() => setLoadEntities(true)}
    >
      <Select
        size="xs"
        w={160}
        clearable
        searchable
        aria-label="Quick filter campaign"
        data-testid="quick-filter-campaign"
        placeholder="All Campaigns"
        comboboxProps={{ zIndex: 350 }}
        data={toOpts(campaignsQ.data)}
        value={currentEqualsValue(filters, "campaignId")}
        onChange={(val) => onApply(upsertEqualsFilter(filters, "campaignId", val), dateRange)}
      />
      <Select
        size="xs"
        w={160}
        clearable
        searchable
        aria-label="Quick filter offer"
        data-testid="quick-filter-offer"
        placeholder="All Offers"
        comboboxProps={{ zIndex: 350 }}
        data={toOpts(offersQ.data)}
        value={currentEqualsValue(filters, "offerId")}
        onChange={(val) => onApply(upsertEqualsFilter(filters, "offerId", val), dateRange)}
      />
      <Select
        size="xs"
        w={130}
        clearable
        searchable={scope === "clicks"}
        aria-label={scope === "clicks" ? "Quick filter country" : "Quick filter status"}
        data-testid={scope === "clicks" ? "quick-filter-country" : "quick-filter-status"}
        placeholder={scope === "clicks" ? "All Countries" : "All Statuses"}
        comboboxProps={{ zIndex: 350 }}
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
  const [dateOpen, setDateOpen] = useState(false);
  const triggerText = dateButtonLabel(dateRange);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative">
        <button
          type="button"
          data-testid="log-quick-date"
          aria-label={`Date range: ${triggerText}`}
          aria-expanded={dateOpen}
          className="tc-select flex h-[34px] max-w-[200px] items-center justify-between gap-2 px-2.5 text-left text-xs sm:text-sm"
          onClick={() => setDateOpen((v) => !v)}
        >
          <span className="truncate">{triggerText}</span>
          <Icon name="chevron" width={14} height={14} className="shrink-0 text-[var(--tc-text-muted)]" />
        </button>
        {dateOpen && (
          <DateRange
            ariaLabel="Date range"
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
