// custom-metrics.ts —— 报表页消费自定义指标的公开运行时投影（#14）。
// 走 /api/runtime/custom-metrics（公开只读，与 /api/runtime/currency 同源同缓存语义），
// 不走 /api/admin/settings：报表页无需 admin token，失败时静默返回空列表而不是跳登录。
import {
  evaluateFormula,
  formatMetricValue,
  highlightTone,
  parseFormula,
  type CustomMetricField,
  type HighlightRule,
  type MetricAst,
} from "../../../shared/custom-metrics";

export interface RuntimeMetric {
  id: string;
  name: string;
  formula: string;
  format: "number" | "money" | "percent";
  decimals: number;
  /** #48 Highlighting：条件格式规则（求值见 shared/custom-metrics.ts highlightTone）。 */
  highlighting: HighlightRule[];
}

/** 解析结果缓存：同一指标在一次页面生命周期内只解析一次。 */
export interface CompiledMetric extends RuntimeMetric {
  ast: MetricAst | null;
  error: string | null;
}

export async function fetchCustomMetrics(signal?: AbortSignal): Promise<RuntimeMetric[]> {
  try {
    const res = await fetch("/api/runtime/custom-metrics", { signal, cache: "no-store" });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; items?: RuntimeMetric[] };
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

/** 编译一次：非法公式保留列但标记 error，表格渲染 "—" 而不是整页失败。 */
export function compileMetrics(items: RuntimeMetric[]): CompiledMetric[] {
  return items.map((m) => {
    const parsed = parseFormula(m.formula);
    return parsed.ok ? { ...m, ast: parsed.ast, error: null } : { ...m, ast: null, error: parsed.error };
  });
}

export function metricValue(metric: CompiledMetric, row: Partial<Record<CustomMetricField, number>>): number | null {
  if (!metric.ast) return null;
  return evaluateFormula(metric.ast, row);
}

export { evaluateFormula, formatMetricValue, highlightTone, parseFormula };
export type { CustomMetricField, HighlightRule, MetricAst };
