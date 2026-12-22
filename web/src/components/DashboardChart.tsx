import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useTranslation } from "react-i18next";
import type { Bucket, TimeSeriesPoint } from "../lib/report";
import { chartDataSummary, chartSummaryLabel, isChartNavKey, nextChartIndex } from "../lib/chart-a11y";
import { CHART_CHROME, useChartTheme } from "../lib/chart-palette";
import { useDisplayCurrency } from "../lib/display-currency";
import { useDisplayTimezone } from "../lib/display-timezone";
import {
  buildDashboardChartModel,
  buildMonotonePath,
  CHART_SERIES_DEFS,
  formatChartSeriesValue,
  WEB_PERF_SERIES_DEFS,
  type ChartDataRow,
  type ChartSeriesDescriptor,
  type ChartSeriesKey,
  type DashboardChartModel,
  type GroupSeriesInput,
} from "../lib/chart-model";

interface PlotBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

function getPlotBounds(svgWidth: number, plotHeight: number, showRightAxis: boolean): PlotBounds {
  const left = 50;
  const right = Math.max(left + 40, svgWidth - (showRightAxis ? 46 : 12));
  const top = 10;
  const bottom = Math.max(top + 40, plotHeight - 24);
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

function mapX(index: number, count: number, bounds: PlotBounds): number {
  if (count <= 1) return bounds.left + bounds.width / 2;
  return bounds.left + (index / (count - 1)) * bounds.width;
}

function mapY(value: number, domain: readonly [number, number], bounds: PlotBounds): number {
  const span = domain[1] - domain[0] || 1;
  const ratio = (value - domain[0]) / span;
  return bounds.bottom - ratio * bounds.height;
}

function pickXAxisIndices(count: number, plotWidth: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const maxLabels = Math.max(2, Math.floor(plotWidth / 76));
  if (count <= maxLabels) return Array.from({ length: count }, (_, i) => i);
  const step = Math.ceil((count - 1) / (maxLabels - 1));
  const indices: number[] = [];
  for (let i = 0; i < count - 1; i += step) {
    if (count - 1 - i >= step * 0.45) indices.push(i);
  }
  indices.push(count - 1);
  return indices;
}

function ChartGridAndAxes({
  model,
  bounds,
  chrome,
  leftAxisLabel,
  rightAxisLabel,
}: {
  model: DashboardChartModel;
  bounds: PlotBounds;
  chrome: { grid: string; tick: string; axisLine: string };
  leftAxisLabel: string;
  rightAxisLabel: string;
}) {
  const xIndices = pickXAxisIndices(model.rows.length, bounds.width);
  return (
    <g>
      {[...model.leftTicks].reverse().map((tick) => {
        const y = mapY(tick, model.leftDomain, bounds);
        return (
          <g key={`left-${tick}`}>
            <line
              className="tc-chart-grid-line"
              x1={bounds.left}
              x2={bounds.right}
              y1={y}
              y2={y}
              stroke={chrome.grid}
              strokeWidth={1}
            />
            <text x={bounds.left - 6} y={y + 3.5} textAnchor="end" fontSize={10} fill={chrome.tick}>
              {tick}
            </text>
          </g>
        );
      })}
      <line x1={bounds.left} x2={bounds.left} y1={bounds.top} y2={bounds.bottom} stroke={chrome.axisLine} />
      <text
        className="tc-chart-axis-label"
        x={14}
        y={bounds.top + bounds.height / 2}
        textAnchor="middle"
        fontSize={11}
        fill={chrome.tick}
        transform={`rotate(-90 14 ${bounds.top + bounds.height / 2})`}
      >
        {leftAxisLabel}
      </text>
      {model.showRightAxis && (
        <g>
          <line x1={bounds.right} x2={bounds.right} y1={bounds.top} y2={bounds.bottom} stroke={chrome.axisLine} />
          {model.rightTicks.map((tick) => {
            const y = mapY(tick, model.rightDomain, bounds);
            return (
              <text
                key={`right-${tick}`}
                x={bounds.right + 6}
                y={y + 3.5}
                textAnchor="start"
                fontSize={10}
                fill={chrome.tick}
              >
                {tick}
              </text>
            );
          })}
          <text
            className="tc-chart-axis-label"
            x={bounds.right + 34}
            y={bounds.top + bounds.height / 2}
            textAnchor="middle"
            fontSize={11}
            fill={chrome.tick}
            transform={`rotate(-90 ${bounds.right + 34} ${bounds.top + bounds.height / 2})`}
          >
            {rightAxisLabel}
          </text>
        </g>
      )}
      <line x1={bounds.left} x2={bounds.right} y1={bounds.bottom} y2={bounds.bottom} stroke={chrome.axisLine} />
      {xIndices.map((idx) => {
        const x = mapX(idx, model.rows.length, bounds);
        const anchor =
          idx === 0 && model.rows.length > 1
            ? "start"
            : idx === model.rows.length - 1 && model.rows.length > 1
              ? "end"
              : "middle";
        return (
          <text key={`x-${idx}`} x={x} y={bounds.bottom + 15} textAnchor={anchor} fontSize={11} fill={chrome.tick}>
            {model.rows[idx]?.bucket ?? ""}
          </text>
        );
      })}
    </g>
  );
}

function ChartTooltip({
  row,
  series,
  groupMode,
  groupMetricKey,
  activeX,
  svgWidth,
  containerWidth,
  announce,
}: {
  row: ChartDataRow;
  series: ChartSeriesDescriptor[];
  groupMode: boolean;
  groupMetricKey?: ChartSeriesKey;
  activeX: number;
  svgWidth: number;
  containerWidth: number;
  announce: boolean;
}) {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [tooltipWidth, setTooltipWidth] = useState(0);
  const maxWidth = Math.max(80, Math.min(280, containerWidth - 8));
  // F-DASH-15：测量实际 tooltip 宽度，并按容器边界夹取水平位置（不再只按 55% 阈值左右切换）。
  // 窄屏中段桶位时 left = activePx + 12 可能越出容器；这里保证 [4, containerWidth - width - 4]。
  useLayoutEffect(() => {
    const width = tooltipRef.current?.getBoundingClientRect().width ?? 0;
    if (width > 0 && Math.abs(width - tooltipWidth) > 0.5) setTooltipWidth(width);
  }, [row, series, containerWidth, tooltipWidth]);
  const clampWidth = Math.min(tooltipWidth > 0 ? tooltipWidth : maxWidth, Math.max(0, containerWidth - 8));
  // SVG 以 viewBox 宽度 svgWidth 铺满容器；activeX 是 viewBox 坐标，需换算到容器像素。
  const activePx = svgWidth > 0 ? (activeX / svgWidth) * containerWidth : activeX;
  const left = Math.max(4, Math.min(activePx + 12, containerWidth - clampWidth - 4));
  return (
    <div
      ref={tooltipRef}
      data-testid="chart-tooltip"
      role={announce ? "status" : undefined}
      aria-live={announce ? "polite" : undefined}
      aria-atomic={announce ? true : undefined}
      className="tc-chart-tooltip pointer-events-none absolute top-2 z-30 rounded border px-2.5 py-2 text-xs shadow-md"
      style={{
        background: "var(--tc-surface)",
        borderColor: "var(--tc-border)",
        color: "var(--tc-text)",
        maxWidth,
        left,
      }}
    >
      <div className="mb-1 font-medium" style={{ color: "var(--tc-text)" }}>
        {row.bucket}
      </div>
      <div className="flex flex-col gap-0.5">
        {series.map((s) => (
          <div key={s.key} className="tc-chart-tooltip-item flex items-center justify-between gap-3 leading-5">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 shrink-0 rounded-[1px]"
                style={{ backgroundColor: s.color, opacity: s.strokeOpacity ?? 1 }}
              />
              <span className="truncate" style={{ color: "var(--tc-text)" }}>
                {s.label}
              </span>
            </span>
            <span
              className="tc-chart-tooltip-item-value shrink-0 font-medium tabular-nums"
              style={{ color: "var(--tc-text)" }}
            >
              {formatChartSeriesValue(s.key, row.tooltipValues, groupMode, groupMetricKey)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ChartLegend({ series }: { series: ChartSeriesDescriptor[] }) {
  return (
    <div className="tc-chart-legend flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-1 text-[13px]">
      {series.map((s) => (
        <span
          key={s.key}
          className="tc-chart-legend-item inline-flex items-center gap-1.5 whitespace-nowrap"
          data-series={s.key}
        >
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-[1px]"
            style={{ backgroundColor: s.color, opacity: s.strokeOpacity ?? 1 }}
          />
          <span style={{ color: "var(--tc-text)" }}>{s.label}</span>
        </span>
      ))}
    </div>
  );
}

export default function DashboardChart({
  points,
  bucket,
  height = 220,
  comparePoints,
  conversionsAvailable = true,
  sinceIso,
  untilIso,
  compareSinceIso,
  compareUntilIso,
  seriesLabels,
  groupSeries,
  groupMetricKey,
  selectedMetric,
}: {
  points: TimeSeriesPoint[];
  bucket: Bucket;
  height?: number;
  /** #51 对比区间的时序（compare=off 时为 undefined，不画虚线）。 */
  comparePoints?: TimeSeriesPoint[];
  conversionsAvailable?: boolean;
  sinceIso?: string;
  untilIso?: string;
  compareSinceIso?: string;
  compareUntilIso?: string;
  /** 图例口径覆盖（#498）：Trends 传 all 口径与表头一致；Dashboard 不传保持 confirmed 默认。 */
  seriesLabels?: Partial<Record<ChartSeriesKey, string>>;
  /** #498 维度分组对比：每条 = 一个维度值的时间序列（name 为图例/提示框显示名）。 */
  groupSeries?: GroupSeriesInput[];
  /** #498 分组模式下要对比的单个指标（必须是 SERIES 键）。 */
  groupMetricKey?: ChartSeriesKey;
  /** 可选单指标过滤（如 Web 性能指标 `ttfbP75` / `lcpP75` 等；默认 `"all"` 展示 7 核心指标）。 */
  selectedMetric?: ChartSeriesKey | "all";
}) {
  const { t, i18n } = useTranslation();
  useDisplayCurrency();
  useDisplayTimezone();
  const theme = useChartTheme();
  const chrome = CHART_CHROME[theme];
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [containerWidth, setContainerWidth] = useState(800);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const resolvedSeriesLabels = useMemo(() => {
    const defaults: Partial<Record<ChartSeriesKey, string>> = {};
    for (const def of CHART_SERIES_DEFS) {
      defaults[def.key] = t(`kpi.${def.key}`, { defaultValue: def.label });
    }
    for (const def of WEB_PERF_SERIES_DEFS) {
      defaults[def.key] = t(`trends.metric.${def.key}`, { defaultValue: def.label });
    }
    return seriesLabels ? { ...defaults, ...seriesLabels } : defaults;
  }, [seriesLabels, t, i18n.language]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? el.clientWidth);
      if (next > 0) setContainerWidth((prev) => (prev === next ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const model = useMemo(
    () =>
      buildDashboardChartModel({
        points,
        bucket,
        theme,
        comparePoints,
        conversionsAvailable,
        sinceIso,
        untilIso,
        compareSinceIso,
        compareUntilIso,
        seriesLabels: resolvedSeriesLabels,
        groupSeries,
        groupMetricKey,
        selectedMetric,
      }),
    [
      points,
      bucket,
      theme,
      comparePoints,
      conversionsAvailable,
      sinceIso,
      untilIso,
      compareSinceIso,
      compareUntilIso,
      resolvedSeriesLabels,
      groupSeries,
      groupMetricKey,
      selectedMetric,
    ],
  );

  const svgWidth = Math.max(240, containerWidth);
  const plotHeight = Math.max(150, height - 28);
  const bounds = getPlotBounds(svgWidth, plotHeight, model.showRightAxis);
  const [keyboardMode, setKeyboardMode] = useState(false);
  const activeRow = activeIndex !== null ? model.rows[activeIndex] : undefined;
  const activeX = activeIndex !== null ? mapX(activeIndex, model.rows.length, bounds) : 0;
  const summaryLabel = useMemo(
    () => chartSummaryLabel(model.rows, model.tooltipSeries),
    [model.rows, model.tooltipSeries],
  );
  const summaryRows = useMemo(
    () => chartDataSummary(model.rows, model.tooltipSeries, model.groupMode, model.groupMetricKey),
    [model.rows, model.tooltipSeries, model.groupMode, model.groupMetricKey],
  );

  const updateActiveFromPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg || model.rows.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * svgWidth;
    const svgY = ((clientY - rect.top) / rect.height) * plotHeight;
    if (svgX < bounds.left - 6 || svgX > bounds.right + 6 || svgY < bounds.top - 6 || svgY > bounds.bottom + 6) {
      setActiveIndex(null);
      return;
    }
    if (model.rows.length === 1) {
      setActiveIndex(0);
      return;
    }
    const ratio = (svgX - bounds.left) / bounds.width;
    const idx = Math.max(0, Math.min(model.rows.length - 1, Math.round(ratio * (model.rows.length - 1))));
    setActiveIndex(idx);
  };

  // 鼠标与触屏共用坐标映射：触屏 pointerdown 即显示 tooltip；触摸移动不更新、不 preventDefault，
  // 页面纵向滚动不被阻断（F-DASH-14）。
  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === "touch") return;
    setKeyboardMode(false);
    updateActiveFromPoint(event.clientX, event.clientY);
  };
  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    setKeyboardMode(false);
    updateActiveFromPoint(event.clientX, event.clientY);
  };
  const handlePointerLeave = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === "touch" || event.pointerType === "pen") return;
    setActiveIndex(null);
    setKeyboardMode(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isChartNavKey(event.key)) return;
    event.preventDefault();
    if (event.key === "Escape") {
      setActiveIndex(null);
      setKeyboardMode(false);
      return;
    }
    if (model.rows.length === 0) return;
    const current = activeRow && activeIndex !== null ? activeIndex : null;
    const next = nextChartIndex(current, event.key, model.rows.length);
    setActiveIndex(next);
    setKeyboardMode(next !== null);
  };

  return (
    <div
      ref={containerRef}
      style={{ minHeight: height }}
      className="tc-dashboard-chart relative flex w-full flex-col select-none"
      data-testid="dashboard-chart"
      role="group"
      aria-label={summaryLabel}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="relative w-full" style={{ height: plotHeight }}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${svgWidth} ${plotHeight}`}
          className="block h-full w-full overflow-hidden"
          role="img"
          aria-label={summaryLabel}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerLeave={handlePointerLeave}
        >
          <ChartGridAndAxes
            model={model}
            bounds={bounds}
            chrome={chrome}
            leftAxisLabel={t("dashboard.chart.axisLeft", { defaultValue: "Volume or %" })}
            rightAxisLabel={t("dashboard.chart.axisRight", { defaultValue: "CR" })}
          />
          {model.plotSeries.map((s) => {
            const coords = model.rows.map((row, idx) => ({
              x: mapX(idx, model.rows.length, bounds),
              y: mapY(row.values[s.key] ?? 0, model.leftDomain, bounds),
            }));
            const d = buildMonotonePath(coords);
            return (
              <path
                key={s.key}
                className="tc-chart-line"
                data-series={s.key}
                data-color={s.color}
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={s.strokeWidth}
                strokeDasharray={s.strokeDasharray}
                strokeOpacity={s.strokeOpacity}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
          {activeRow && (
            <g>
              <line
                x1={activeX}
                x2={activeX}
                y1={bounds.top}
                y2={bounds.bottom}
                stroke={chrome.axisLine}
                strokeDasharray="3 3"
              />
              {model.plotSeries.map((s) => (
                <circle
                  key={`dot-${s.key}`}
                  cx={activeX}
                  cy={mapY(activeRow.values[s.key] ?? 0, model.leftDomain, bounds)}
                  r={3}
                  fill={s.color}
                  stroke="var(--tc-surface)"
                  strokeWidth={1.5}
                />
              ))}
            </g>
          )}
        </svg>
        {activeRow && (
          <ChartTooltip
            row={activeRow}
            series={model.tooltipSeries}
            groupMode={model.groupMode}
            groupMetricKey={model.groupMetricKey}
            activeX={activeX}
            svgWidth={svgWidth}
            containerWidth={containerWidth}
            announce={keyboardMode}
          />
        )}
      </div>
      <ul className="sr-only" data-testid="chart-data-summary">
        {summaryRows.map((row) => (
          <li key={row.bucket}>
            <span>{row.bucket}</span>
            {row.values.map((value) => (
              <span key={value.label}>{`: ${value.label} ${value.value}`}</span>
            ))}
          </li>
        ))}
      </ul>
      <ChartLegend series={model.legendSeries} />
    </div>
  );
}
