/**
 * @module web/src/lib/chart-downsample
 * #1956 PR-3: Per-series Min-Max (M4-style) extreme-preserving downsampling guard for SVG charts.
 *
 * Why per-series Min-Max instead of single-envelope or pure visual LTTB:
 *   In multi-series dashboards (clicks, conversions, revenue, profit, etc.), a zero-valued series
 *   must never mask a single-hour outage (drop to 0) or bot spike on another series. Tracking each
 *   series' min/max per bucket preserves every series' extremes while capping total points <= 300.
 */

export const CHART_MAX_POINTS = 300;

export interface DownsampleRowLike {
  values: Record<string, number | undefined>;
}

export interface DownsampleResult<T> {
  rows: T[];
  downsampled: boolean;
  originalPointCount: number;
}

function pickSeriesBucketExtremes<T extends DownsampleRowLike>(
  rows: readonly T[],
  start: number,
  end: number,
  key: string,
): number[] {
  let minIdx = -1;
  let maxIdx = -1;
  let minVal = Number.POSITIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;
  for (let i = start; i < end; i++) {
    const v = rows[i].values[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    if (v < minVal) {
      minVal = v;
      minIdx = i;
    }
    if (v > maxVal) {
      maxVal = v;
      maxIdx = i;
    }
  }
  if (minIdx === -1) return [];
  if (minIdx === maxIdx) return [minIdx];
  return minIdx < maxIdx ? [minIdx, maxIdx] : [maxIdx, minIdx];
}

/**
 * Downsample rows to at most `maxPoints` while preserving first/last points and each series'
 * per-bucket min/max extremes in original chronological order.
 */
export function downsampleChartRows<T extends DownsampleRowLike>(
  rows: readonly T[],
  seriesKeys: readonly string[],
  maxPoints: number = CHART_MAX_POINTS,
): DownsampleResult<T> {
  const originalPointCount = rows.length;
  const cap = Math.max(4, Math.floor(maxPoints));
  if (originalPointCount <= cap) {
    return { rows: [...rows], downsampled: false, originalPointCount };
  }

  const activeKeys = seriesKeys.length > 0 ? seriesKeys : Object.keys(rows[0]?.values ?? {});
  const perBucketBudget = Math.max(2, activeKeys.length * 2);
  const bucketCount = Math.max(1, Math.floor((cap - 2) / perBucketBudget));
  const interiorCount = originalPointCount - 2;
  const selected = new Set<number>([0, originalPointCount - 1]);

  for (let b = 0; b < bucketCount; b++) {
    const start = 1 + Math.floor((b * interiorCount) / bucketCount);
    const end = 1 + Math.floor(((b + 1) * interiorCount) / bucketCount);
    if (start >= end) continue;
    for (const key of activeKeys) {
      for (const idx of pickSeriesBucketExtremes(rows, start, end, key)) {
        if (selected.size < cap) selected.add(idx);
      }
    }
  }

  const sortedIndices = [...selected].sort((a, b) => a - b);
  return {
    rows: sortedIndices.map((idx) => rows[idx]),
    downsampled: true,
    originalPointCount,
  };
}
