// flow-filter-telemetry.ts —— #1190 D4 F3：把 `flow_filter_unavailable`（不可用静默 fail-closed）
// 从「仅 console.warn」提升为可观测：写入 CACHE_AE 供探针/看板用 Analytics SQL 读取。
// 镜像 cache-telemetry-ae.ts / ae.ts 的非阻塞、绝不抛错模式。
//
// 索引隔离：复用 CACHE_AE 绑定，用独立 `indexes[0] = "__flow_filter"` 命名空间，
// 与命中率遥测（"__cache"）及点击 AE 查询隔离。
// 写入限频由调用方（click-legacy-snapshots 的 60s/campaign warn 闸门）负责，本模块只做编码+写入。
// writeDataPoint 非阻塞，**不得 await**（避免拖慢热路径）。
//
// 读取示例（Analytics SQL，口径与 flow-click-counts 一致）：
//   SELECT index1 AS reason, count() FROM
//     events.analyticsEngine."keitaro_cache_events"__balance ...  -- 见 ae/analytics 契约
//   WHERE index0 = '__flow_filter' AND timestamp >= $from GROUP BY index1
//（AnalyticsEngineDataset / AnalyticsEngineDataPoint 为本仓 ambient 全局类型，无需 import。）

/** 与其余 AE 命名空间隔离的 flow-filter 遥测索引。 */
export const FLOW_FILTER_TELEMETRY_INDEX = "__flow_filter";

export type FlowFilterUnavailableReason =
  "invalid_configuration" | "unsupported_pattern" | "count_unavailable" | "input_unavailable" | "unknown_filter";

export interface FlowFilterUnavailableRecord {
  campaignId: string | null;
  flowId: string | null;
  /** 判定不可用的原因；多行时逗号连接去重。 */
  reason: string;
  /** 本次不可用行数。 */
  count: number;
  /** 断言时刻（ms）；小时桶由 at 派生。 */
  at: number;
}

/** 编码为 AE datapoint（indexes=[命名空间, reason]；doubles=[at]；blobs=[campaignId, flowId, count]）。 */
export function encodeFlowFilterUnavailablePoint(record: FlowFilterUnavailableRecord) {
  return {
    indexes: [FLOW_FILTER_TELEMETRY_INDEX, record.reason],
    doubles: [record.at],
    blobs: [String(record.campaignId ?? ""), String(record.flowId ?? ""), String(record.count)],
  };
}

/** 非阻塞写一条不可用遥测点到 AE；dataset 缺失/无 writeDataPoint 时静默跳过（不拖累热路径）。
 *  **绝不抛出**：写失败/编码异常都被吞掉（遥测是 best-effort，永远不得破坏点击热路径）。 */
export function writeFlowFilterUnavailablePoint(
  ae: AnalyticsEngineDataset | undefined,
  record: FlowFilterUnavailableRecord,
): void {
  if (!ae || typeof ae.writeDataPoint !== "function") return;
  try {
    ae.writeDataPoint(encodeFlowFilterUnavailablePoint(record));
  } catch {
    /* 遥测写入失败/数据集未供应：静默丢弃，绝不向上抛出导致 503。 */
  }
}

/** 供 console.warn 与看板共用的简短 human-readable 摘要。 */
export function flowFilterUnavailableBrief(record: FlowFilterUnavailableRecord): string {
  return `${record.reason}${record.count > 1 ? `(x${record.count})` : ""}`;
}
