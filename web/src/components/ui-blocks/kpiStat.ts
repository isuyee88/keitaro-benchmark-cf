/**
 * Issue #1641 Step 2：指标卡（Stats Cards）统一数值格式化、环比方向与安全兜底工具。
 * 避免空值/NaN 渲染异常与延迟/CLS 类指标的环比方向语义反转。
 */

export type MetricTrendPolarity = 'higher-better' | 'lower-better' | 'neutral';

export interface KpiDeltaEvaluation {
  deltaText: string | null;
  isPositiveOutcome: boolean | null;
}

export function formatKpiStatValue(
  rawValue: number | string | null | undefined,
  options?: { unit?: string; fallback?: string; decimals?: number },
): string {
  const fallback = options?.fallback ?? '—';
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return fallback;
  }

  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) return fallback;
    const formatted =
      typeof options?.decimals === 'number'
        ? rawValue.toFixed(options.decimals)
        : rawValue.toLocaleString('en-US');
    return options?.unit ? `${formatted}${options.unit}` : formatted;
  }

  const parsed = Number(rawValue);
  if (rawValue.trim() !== '' && Number.isFinite(parsed) && typeof options?.decimals === 'number') {
    const formatted = parsed.toFixed(options.decimals);
    return options?.unit ? `${formatted}${options.unit}` : formatted;
  }

  return options?.unit ? `${rawValue}${options.unit}` : rawValue;
}

export function evaluateKpiDelta(
  deltaPercent: number | null | undefined,
  polarity: MetricTrendPolarity = 'higher-better',
): KpiDeltaEvaluation {
  if (deltaPercent === null || deltaPercent === undefined || !Number.isFinite(deltaPercent)) {
    return { deltaText: null, isPositiveOutcome: null };
  }

  const sign = deltaPercent > 0 ? '+' : '';
  const deltaText = `${sign}${deltaPercent.toFixed(1)}%`;

  if (polarity === 'neutral' || deltaPercent === 0) {
    return { deltaText, isPositiveOutcome: null };
  }

  const isPositiveOutcome =
    polarity === 'higher-better' ? deltaPercent > 0 : deltaPercent < 0;

  return { deltaText, isPositiveOutcome };
}
