import React from 'react';
import {
  evaluateKpiDelta,
  formatKpiStatValue,
  type MetricTrendPolarity,
} from './kpiStat';

export interface KpiStatBlockProps {
  label: string;
  value: number | string | null | undefined;
  unit?: string;
  decimals?: number;
  deltaPercent?: number | null;
  polarity?: MetricTrendPolarity;
  hint?: string;
  fallback?: string;
}

/**
 * Issue #1641 Step 2 可复用 Stats Card 组件（对齐 mantinedev/ui.mantine.dev Stats 区块与 Mantine v9 语义）。
 * 负责安全格式化主指标、处理空值/NaN 兜底，并按指标极性渲染趋势反馈。
 */
export function KpiStatBlock({
  label,
  value,
  unit,
  decimals,
  deltaPercent,
  polarity = 'higher-better',
  hint,
  fallback = '—',
}: KpiStatBlockProps) {
  const formattedValue = formatKpiStatValue(value, { unit, decimals, fallback });
  const { deltaText, isPositiveOutcome } = evaluateKpiDelta(deltaPercent, polarity);

  const deltaToneClass =
    isPositiveOutcome === true
      ? 'tc-kpi-delta--positive'
      : isPositiveOutcome === false
        ? 'tc-kpi-delta--negative'
        : 'tc-kpi-delta--neutral';

  return (
    <div
      className="tc-kpi-stat-block"
      data-testid="ui1641-kpi-stat-block"
      data-polarity={polarity}
      data-outcome={isPositiveOutcome === null ? 'neutral' : String(isPositiveOutcome)}
    >
      <div className="tc-kpi-stat-block__header">
        <span className="tc-kpi-stat-block__label">{label}</span>
        {deltaText ? (
          <span className={`tc-kpi-delta ${deltaToneClass}`} data-testid="ui1641-kpi-delta">
            {deltaText}
          </span>
        ) : null}
      </div>
      <div className="tc-kpi-stat-block__value" data-testid="ui1641-kpi-value">
        {formattedValue}
      </div>
      {hint ? (
        <div className="tc-kpi-stat-block__hint" data-testid="ui1641-kpi-hint">
          {hint}
        </div>
      ) : null}
    </div>
  );
}
