/**
 * @module web/src/pages/create-report/reportColumns
 * Column builders (built-in metrics, custom metrics, grid columns with Mantine Checkbox) and CSV serializer.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Checkbox } from "@mantine/core";
import type { TFunction } from "i18next";

import DimensionValue from "../../components/DimensionValue";
import EntityRefLink from "../../components/EntityRefLink";
import {
  ReportRowBlockButton,
  ReportRowPauseButton,
  actionableEntityForDim,
  blockRuleTypeForDim,
  type BulkBlockItem,
} from "../../components/ReportRowActions";
import ToneValue from "../../components/ToneValue";
import { estimateAutoColumnWidth } from "../../lib/column-auto-width";
import { orderedColumns, resolveGridOrder } from "../../lib/column-order";
import { csvCell } from "../../lib/csv";
import { formatMetricValue, highlightTone, metricValue, type CompiledMetric } from "../../lib/custom-metrics";
import { dimensionKindForColumn } from "../../lib/dimension-visuals";
import { entityLabel } from "../../lib/entity-label";
import { dimensionEntity } from "../../lib/entity-link";
import {
  ENTITY_DIMENSION_KEYS,
  fmtInt,
  fmtMoney,
  fmtPct,
  type Dim,
  type GroupedRow,
  type GroupingDim,
} from "../../lib/report";
import { metricTotalValue, reportMetricByKey, type ReportMetric } from "../../lib/report-catalog";
import { gradeCwvMetric, isCwvMetricKey, rumGradeClass } from "../../lib/rum-grade";
import {
  dimLabel,
  groupingValueText,
  type AppliedReportConfig,
  type GroupedReportData,
  type MetricColumn,
} from "./types";

function formatCatalogValue(metric: ReportMetric, value: number): string {
  if (metric.kind === "money") return fmtMoney(value);
  if (metric.kind === "pct") return fmtPct(value);
  if (metric.kind === "decimal3") return value.toFixed(3);
  return fmtInt(value);
}

/** Builds a MetricColumn from a built-in report catalog metric. */
export function catalogColumn(metric: ReportMetric, t: TFunction): MetricColumn {
  const label = t(`report.metric.${metric.key}`, { defaultValue: metric.label });
  const rawOf = (r: GroupedRow): number | null => {
    const raw = (r as unknown as Record<string, unknown>)[metric.key];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  };
  const isMissing = (r: GroupedRow) => Boolean(metric.optional) && rawOf(r) === null;
  const text = (r: GroupedRow) => (isMissing(r) ? "—" : formatCatalogValue(metric, metric.compute(r)));
  const tonal = metric.key === "revenue" || metric.key === "profit" || metric.key === "roi";
  const prof = metric.key === "profit" || metric.key === "roi";
  const render = (r: GroupedRow) => {
    if (isMissing(r)) return "—";
    if (isCwvMetricKey(metric.key)) {
      const raw = rawOf(r);
      const tone = raw === null ? "" : rumGradeClass(gradeCwvMetric(metric.key, raw));
      return tone ? <span className={tone}>{text(r)}</span> : text(r);
    }
    return tonal ? <ToneValue value={metric.compute(r)} text={text(r)} prof={prof} /> : text(r);
  };
  const sortValue = (r: GroupedRow) => {
    if (isMissing(r)) return null;
    const v = metric.compute(r);
    return Number.isFinite(v) ? v : null;
  };
  return { key: metric.key, label, text, render, sortValue };
}

/** Computes the formatted Σ totals row cell value for a built-in metric key (#46). */
export function totalCell(key: string, rows: GroupedRow[]): string {
  const metric = reportMetricByKey(key);
  if (!metric) return "—";
  const value = metricTotalValue(metric, rows);
  return value === null ? "—" : formatCatalogValue(metric, value);
}

/** Builds a MetricColumn from a client-evaluated custom metric (#14, #48). */
export function customColumn(metric: CompiledMetric): MetricColumn {
  const text = (r: GroupedRow): string => {
    const value = metricValue(metric, r);
    if (value === null) return "—";
    return metric.format === "money"
      ? fmtMoney(value, metric.decimals)
      : formatMetricValue(value, metric.format, metric.decimals);
  };
  const render = (r: GroupedRow): ReactNode => {
    const value = metricValue(metric, r);
    const tone = value === null ? null : highlightTone(metric.highlighting?.[0], value);
    return <ToneValue value={value} text={text(r)} forcedTone={tone} />;
  };
  return {
    key: `custom:${metric.id}`,
    ast: metric.ast,
    label: metric.error ? `${metric.name} (invalid formula)` : metric.name,
    text,
    render,
    sortValue: (r: GroupedRow) => metricValue(metric, r),
  };
}

/** Serializes grouped report rows into CSV respecting column order and entity labels. */
export function toCsv(
  rows: GroupedRow[],
  dims: GroupingDim[],
  metrics: Array<Pick<MetricColumn, "key" | "label" | "text">>,
  order: readonly string[],
  labels: Record<string, Record<string, string>>,
  resolveDimLabel: (dim: GroupingDim) => string,
): string {
  const catalog = [
    ...dims.map((dim, index) => ({
      key: `dim-${dim}`,
      label: resolveDimLabel(dim),
      text: (row: GroupedRow) => {
        const value = row.values[index] ?? "";
        return ENTITY_DIMENSION_KEYS.has(dim as Dim) ? entityLabel(labels[dim]?.[value], value) : value;
      },
    })),
    ...metrics,
  ];
  const columns = orderedColumns(
    catalog,
    resolveGridOrder(
      catalog.map((column) => column.key),
      order,
      metrics.map((metric) => metric.key),
    ),
  );
  const head = columns.map((column) => csvCell(column.label)).join(",");
  const body = rows.map((row) => columns.map((column) => csvCell(column.text(row))).join(","));
  return [head, ...body].join("\n");
}

type BlockTarget = {
  blockIdx: number;
  blockType: NonNullable<ReturnType<typeof blockRuleTypeForDim>>;
  campIdx: number;
};

function buildSelectionColumn(
  activeApplied: AppliedReportConfig | null,
  activeBlockTarget: BlockTarget | null,
  selectedRows: Record<string, BulkBlockItem>,
  onSelectRows: Dispatch<SetStateAction<Record<string, BulkBlockItem>>>,
) {
  if (!activeBlockTarget) return [];
  return [
    {
      key: "__select",
      label: "",
      width: 34,
      render: (r: GroupedRow) => {
        const rowKey = r.values.join("|");
        const campId =
          (activeBlockTarget.campIdx >= 0 ? r.values[activeBlockTarget.campIdx] : activeApplied?.filters?.campaignId) ??
          "";
        const val = r.values[activeBlockTarget.blockIdx] ?? "";
        if (!campId || !val || val === "(empty)" || val === "—") return null;
        return (
          <Checkbox
            aria-label={`Select ${val}`}
            size="sm"
            checked={Boolean(selectedRows[rowKey])}
            onChange={(e) => {
              const nextChecked = e.currentTarget.checked;
              onSelectRows((cur) => {
                const next = { ...cur };
                if (nextChecked)
                  next[rowKey] = { campaignId: campId, ruleType: activeBlockTarget.blockType, value: val };
                else delete next[rowKey];
                return next;
              });
            }}
          />
        );
      },
    },
  ];
}

function renderDimCell(d: GroupingDim, val: string, queryData: GroupedReportData | undefined, t: TFunction) {
  const rawLabel = queryData?.labels?.[d]?.[val];
  const fullText = rawLabel ? entityLabel(rawLabel, val) : groupingValueText(d, val, t) || "—";
  const kind = dimensionKindForColumn(d as Dim);
  return (
    <span className="block max-w-[280px] truncate" title={fullText.length > 20 ? fullText : undefined}>
      {ENTITY_DIMENSION_KEYS.has(d as Dim) ? (
        <EntityRefLink entity={dimensionEntity(d)!} id={val} label={fullText} />
      ) : kind ? (
        <DimensionValue kind={kind} value={val || t("report.unknownDimension")} />
      ) : (
        fullText
      )}
    </span>
  );
}

function buildDimensionColumns(
  activeApplied: AppliedReportConfig | null,
  pageRows: GroupedRow[],
  queryData: GroupedReportData | undefined,
  t: TFunction,
) {
  return (activeApplied?.dims ?? []).map((d, i) => {
    const resolveDisplayLabel = (r: GroupedRow) => {
      const val = r.values[i] ?? "";
      const rawLabel = queryData?.labels?.[d]?.[val];
      return rawLabel ? entityLabel(rawLabel, val) : groupingValueText(d, val, t) || "";
    };
    return {
      key: `dim-${d}`,
      label: dimLabel(d, t),
      sortValue: (r: GroupedRow) => resolveDisplayLabel(r),
      width: estimateAutoColumnWidth(d, dimLabel(d, t), pageRows, (r) => resolveDisplayLabel(r) || "—"),
      render: (r: GroupedRow) => renderDimCell(d, r.values[i] ?? "", queryData, t),
    };
  });
}

function isValidCellValue(value: string | undefined): value is string {
  return Boolean(value && value !== "(empty)" && value !== "—");
}

function renderBlockAction(r: GroupedRow, activeApplied: AppliedReportConfig) {
  const dimsList = activeApplied.dims;
  const blockIdx = dimsList.findIndex((d) => blockRuleTypeForDim(d) !== null);
  const blockType = blockIdx >= 0 ? blockRuleTypeForDim(dimsList[blockIdx]) : null;
  const campIdx = dimsList.indexOf("campaignId");
  const campId = (campIdx >= 0 ? r.values[campIdx] : activeApplied.filters?.campaignId) ?? "";
  const val = r.values[blockIdx];
  if (!blockType || !campId || campId === "(empty)" || !isValidCellValue(val)) return null;
  return <ReportRowBlockButton campaignId={campId} ruleType={blockType} value={val} />;
}

function renderRowAction(r: GroupedRow, activeApplied: AppliedReportConfig, queryData: GroupedReportData | undefined) {
  const blockBtn = renderBlockAction(r, activeApplied);
  if (blockBtn) return blockBtn;
  const primaryDim = activeApplied.dims[0];
  const entity = actionableEntityForDim(primaryDim);
  const id = r.values[0];
  if (!entity || !isValidCellValue(id)) return null;
  const rawLabel = queryData?.labels?.[primaryDim]?.[id];
  return <ReportRowPauseButton target={{ entity, id, label: rawLabel ? entityLabel(rawLabel, id) : id }} />;
}

function buildActionColumns(activeApplied: AppliedReportConfig | null, queryData: GroupedReportData | undefined) {
  const hasEntity = actionableEntityForDim(activeApplied?.dims?.[0]);
  const hasBlock =
    activeApplied?.dims?.some((d) => blockRuleTypeForDim(d) !== null) &&
    (Boolean(activeApplied.filters?.campaignId) || activeApplied.dims.includes("campaignId"));
  if (!activeApplied || (!hasEntity && !hasBlock)) return [];
  return [
    {
      key: "__actions",
      label: "Action",
      align: "right" as const,
      width: 88,
      render: (r: GroupedRow) => renderRowAction(r, activeApplied, queryData),
    },
  ];
}

/** Builds the ReportGrid column definitions (selection, dimensions, metrics, row actions). */
export function buildReportGridColumns({
  activeApplied,
  activeBlockTarget,
  pageRows,
  queryData,
  shown,
  selectedRows,
  onSelectRows,
  t,
}: {
  activeApplied: AppliedReportConfig | null;
  activeBlockTarget: BlockTarget | null;
  pageRows: GroupedRow[];
  queryData: GroupedReportData | undefined;
  shown: MetricColumn[];
  selectedRows: Record<string, BulkBlockItem>;
  onSelectRows: Dispatch<SetStateAction<Record<string, BulkBlockItem>>>;
  t: TFunction;
}) {
  return [
    ...buildSelectionColumn(activeApplied, activeBlockTarget, selectedRows, onSelectRows),
    ...buildDimensionColumns(activeApplied, pageRows, queryData, t),
    ...shown.map((m) => ({
      key: m.key,
      label: m.label,
      align: "right" as const,
      sortValue: m.sortValue,
      width: estimateAutoColumnWidth(m.key, m.label, pageRows, (r) => m.text(r)),
      render: m.render,
    })),
    ...buildActionColumns(activeApplied, queryData),
  ];
}
