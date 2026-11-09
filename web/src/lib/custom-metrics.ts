// custom-metrics.ts —— 报表页读取受管理员鉴权保护的自定义指标投影（#14、#230）。
// 可选列读取失败时回退空列表，保留调用方取消信号；报表主请求负责会话失效导航。
import { getToken } from "./auth";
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
    const token = getToken();
    const res = await fetch("/api/runtime/custom-metrics", {
      signal,
      cache: "no-store",
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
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
