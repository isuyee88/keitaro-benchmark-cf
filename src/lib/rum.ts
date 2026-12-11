// rum.ts —— #1195 真实用户测量（RUM）：接收 web-vitals 上报，非阻塞写 AE 独立数据集。
//
// 证据链目标（#1148 CWV / #1195 D9 F2）：为管理端 SPA 的 LCP/INP/CLS/FCP/TTFB 建立真实用户证据，
// 补齐「perf-telemetry 只测匿名 /login、perf-gate 仍 --skip-lighthouse、全仓无 RUM」的缺环。
//
// 纪律：
//   - 只记录 metric / value / id / delta / pathname（无 query、无 token、无完整 URL），绝不写敏感字段。
//   - 匿名（未登录）请求只记 metric，path 记为空串（「登录前允许 LCP 上报，但不记敏感」）。
//   - AE `writeDataPoint` 非阻塞，**不得 await**（避免拖慢请求）；写失败静默丢弃，绝不抛 503。
//
// （AnalyticsEngineDataset / AnalyticsEngineDataPoint 为本仓 ambient 全局类型，见 cache-telemetry-ae.ts。）

/** 与点击/缓存 AE 查询隔离的 RUM 索引命名空间。 */
export const RUM_INDEX = "__rum";

/** AE 按数组顺序映射到 blob1… 和 double1…，由写入与摘要查询共用。 */
export const RUM_AE_FIELDS = {
  blobs: ["delta", "path", "metric"],
  doubles: ["recordedAt", "value"],
} as const;

/** web-vitals 默认 build 上报的五类指标（metric.name 精确匹配）。 */
export const RUM_METRIC_NAMES = ["LCP", "INP", "CLS", "FCP", "TTFB"] as const;
export type RumMetricName = (typeof RUM_METRIC_NAMES)[number];

/** value/delta 上限（ms）：LCP/TTFB 秒级、INP/CLS 合理上界；杜绝超界值污染分布。 */
export const RUM_VALUE_CAP_MS = 120_000;

export const RUM_ID_MAX = 64;
export const RUM_PATH_MAX = 256;

/** 摘要中匿名（未登录）上报的路径分组。 */
export const RUM_ANON_PATH = "__anon";

export interface RumReport {
  name: RumMetricName;
  value: number;
  id: string;
  delta: number;
  /** 规范化后的 pathname（不带 query/token）。未登录匿名上报记为空串（不记敏感）。 */
  path: string;
}

export type ParseRumResult = { ok: true; report: RumReport } | { ok: false; reason: string };

export function isRumMetricName(name: unknown): name is RumMetricName {
  return typeof name === "string" && (RUM_METRIC_NAMES as readonly string[]).includes(name);
}

function finiteInRange(v: unknown, cap: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= cap;
}

function validId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= RUM_ID_MAX;
}

/** 规范化 path：仅接受纯 pathname（剔除 query/hash/空白，须以 / 开头并限长）；非法/缺失 → 空串。 */
function sanitizePath(v: unknown): string {
  if (typeof v !== "string" || v.length === 0) return "";
  const cleaned = v.replace(/[?#].*$/, "").trim();
  return cleaned.startsWith("/") && cleaned.length <= RUM_PATH_MAX ? cleaned : "";
}

/**
 * 校验并规范化一条 RUM 上报。
 * @param authenticated 是否持有有效登录 token；为 false 时即使 body 携带 path 也丢弃（不记敏感）。
 */
export function parseRumReport(body: unknown, opts: { authenticated: boolean }): ParseRumResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "invalid_body" };
  const b = body as Record<string, unknown>;

  if (!isRumMetricName(b.name)) return { ok: false, reason: "invalid_metric" };
  if (!finiteInRange(b.value, RUM_VALUE_CAP_MS)) return { ok: false, reason: "invalid_value" };
  if (!finiteInRange(b.delta, RUM_VALUE_CAP_MS)) return { ok: false, reason: "invalid_delta" };
  if (!validId(b.id)) return { ok: false, reason: "invalid_id" };

  const path = opts.authenticated ? sanitizePath(b.path) : "";
  return {
    ok: true,
    report: { name: b.name as RumMetricName, value: b.value, id: b.id as string, delta: b.delta, path },
  };
}

/** AE 单索引保留 RUM 命名空间，metric 和 path 作为文本维度。 */
export function encodeRumPoint(report: RumReport, at = Date.now()) {
  const blobs = { delta: String(Math.round(report.delta)), path: report.path, metric: report.name };
  const doubles = { recordedAt: at, value: report.value };
  return {
    indexes: [RUM_INDEX],
    doubles: RUM_AE_FIELDS.doubles.map((field) => doubles[field]),
    blobs: RUM_AE_FIELDS.blobs.map((field) => blobs[field]),
  };
}

/** 非阻塞写一条 RUM 点到 AE；dataset 缺失/无 writeDataPoint/写失败时静默跳过（telemetry best-effort）。 */
export function writeRumPoint(ae: AnalyticsEngineDataset | undefined, report: RumReport, at = Date.now()): void {
  if (!ae || typeof ae.writeDataPoint !== "function") return;
  try {
    ae.writeDataPoint(encodeRumPoint(report, at));
  } catch {
    /* 遥测写入失败/数据集未供应：静默丢弃，绝不向上抛出导致 4xx/5xx。 */
  }
}
