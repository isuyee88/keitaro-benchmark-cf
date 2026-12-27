/**
 * @module web/src/components/OfferDiscoveryFilterBar
 * Filter bar for universal affiliate Offer discovery (Presets, EPC, CR%, Commission, Payout, Country, Approval).
 */
import { Button, Checkbox, NativeSelect, NumberInput, TextInput } from "@mantine/core";
import {
  OFFER_SYNC_FILTER_PRESETS,
  type OfferSyncFilters,
  type OfferSyncSortKey,
} from "../../../shared/offer-sync-filters";

export interface OfferDiscoveryFilterBarProps {
  filters: OfferSyncFilters;
  countryText: string;
  presetId: string;
  busy: boolean;
  onPresetChange: (id: string) => void;
  onPatch: (patch: Partial<OfferSyncFilters>) => void;
  onCountryChange: (raw: string) => void;
  onPreview: () => void;
}

const PRESET_OPTIONS = [
  { value: "custom", label: "自定义条件" },
  ...OFFER_SYNC_FILTER_PRESETS.map((p) => ({ value: p.id, label: p.label })),
];

const SORT_OPTIONS = [
  { value: "epc", label: "按 EPC 降序" },
  { value: "cr", label: "按转化率 CR 降序" },
  { value: "commissionRate", label: "按佣金率降序" },
  { value: "payout", label: "按单笔 Payout 降序" },
  { value: "name", label: "按名称排序" },
];

function numOrNull(val: string | number): number | null {
  if (val === "" || val === null || val === undefined) return null;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function PrimaryFilterRow({
  filters,
  countryText,
  presetId,
  onPresetChange,
  onPatch,
  onCountryChange,
}: OfferDiscoveryFilterBarProps) {
  return (
    <div className="grid gap-2 md:grid-cols-4">
      <NativeSelect
        size="xs"
        label="选品预设"
        data-testid="offer-discovery-preset"
        value={presetId}
        data={PRESET_OPTIONS}
        onChange={(e) => onPresetChange(e.currentTarget.value)}
      />
      <TextInput
        size="xs"
        label="关键词 / Brand ID（逗号分隔直查）"
        placeholder="如 136976, 107127 或品牌名"
        data-testid="offer-discovery-query"
        value={filters.query}
        onChange={(e) => onPatch({ query: e.currentTarget.value })}
      />
      <TextInput
        size="xs"
        label="目标国家（逗号分隔）"
        placeholder="如 US,GB"
        data-testid="offer-discovery-countries"
        value={countryText}
        onChange={(e) => onCountryChange(e.currentTarget.value)}
      />
      <NativeSelect
        size="xs"
        label="排序方式"
        value={filters.sortBy}
        data={SORT_OPTIONS}
        onChange={(e) => onPatch({ sortBy: e.currentTarget.value as OfferSyncSortKey })}
      />
    </div>
  );
}

function MetricThresholdRow({ filters, busy, onPatch, onPreview }: OfferDiscoveryFilterBarProps) {
  return (
    <div className="space-y-2">
      <div className="grid gap-2 md:grid-cols-4">
        <NumberInput
          size="xs"
          label="最低 EPC ($)"
          min={0}
          decimalScale={2}
          placeholder="如 1.00"
          data-testid="offer-discovery-min-epc"
          value={filters.minEpc ?? ""}
          onChange={(v) => onPatch({ minEpc: numOrNull(v) })}
        />
        <NumberInput
          size="xs"
          label="最低 CR (%)"
          min={0}
          max={100}
          decimalScale={2}
          placeholder="如 1.5"
          data-testid="offer-discovery-min-cr"
          value={filters.minCr ?? ""}
          onChange={(v) => onPatch({ minCr: numOrNull(v) })}
        />
        <NumberInput
          size="xs"
          label="最低佣金率 (%)"
          min={0}
          max={100}
          decimalScale={1}
          placeholder="如 10"
          value={filters.minCommissionRate ?? ""}
          onChange={(v) => onPatch({ minCommissionRate: numOrNull(v) })}
        />
        <NumberInput
          size="xs"
          label="最低 Payout ($，CPA 用)"
          min={0}
          decimalScale={2}
          placeholder="固定单价如 40"
          value={filters.minPayout ?? ""}
          onChange={(v) => onPatch({ minPayout: numOrNull(v) })}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs whitespace-nowrap text-[var(--tc-muted)]">起始页</span>
            <NumberInput
              size="xs"
              min={1}
              max={200}
              w={72}
              aria-label="起始页"
              data-testid="offer-discovery-page"
              value={filters.page ?? 1}
              onChange={(v) => onPatch({ page: Math.max(1, numOrNull(v) ?? 1) })}
            />
          </div>
          <Checkbox
            size="xs"
            label="仅已获批"
            className="whitespace-nowrap"
            checked={filters.onlyApproved}
            onChange={(e) => onPatch({ onlyApproved: e.currentTarget.checked })}
          />
        </div>
        <Button size="xs" loading={busy} data-testid="offer-discovery-fetch" onClick={onPreview}>
          拉取筛选
        </Button>
      </div>
    </div>
  );
}

export default function OfferDiscoveryFilterBar(props: OfferDiscoveryFilterBarProps) {
  return (
    <div className="space-y-2 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3">
      <PrimaryFilterRow {...props} />
      <MetricThresholdRow {...props} />
    </div>
  );
}
