// flow-cap-telemetry.ts —— #1187 D1 F2：把 `flow_cap_unavailable` / `flow_cap_release_unavailable`
// （Flow 容量 DO 预留/退还 RPC 失败，此前只有 console.warn）从「仅日志」提升为可观测：
// 写入 CACHE_AE 供探针/看板/告警用 Analytics SQL 读取。镜像 flow-filter-telemetry.ts /
// cache-telemetry-ae.ts 的非阻塞、绝不抛错模式。
//
// 索引隔离：复用 CACHE_AE 绑定，用独立 `indexes[0] = "__flow_cap"` 命名空间，与点击 AE
// （CLICK_AE 的 `__cache` 命中率、`__d7zero`）、Flow 过滤不可用（`__flow_filter`）、
// 容量超发（`__capacity`）隔离；不新增绑定、不改数据集。
// 列布局：indexes=[__flow_cap, reason]、doubles=[at]、blobs=[campaignId, flowId]。
// 写入按 (campaignId, flowId, reason) 做进程内 60s 限频：DO 故障时每击都可能失败，
// 不设闸会把 AE 写放大到点击量级。console.warn 仍保持原样作为日志兜底（不受本闸影响）。
// writeDataPoint 非阻塞，**不得 await**（避免拖慢 302 热路径）；本模块不做任何 I/O 读取。
//
// 读取示例（Analytics SQL；CACHE_AE 生产数据集 keitaro_cache_events，preview 为 keitaro_cache_events_preview）：
//   SELECT index2 AS reason, blob1 AS campaign_id, blob2 AS flow_id, count() AS events
//   FROM events.analyticsEngine."keitaro_cache_events"
//   WHERE index1 = '__flow_cap' AND timestamp >= $since AND timestamp < $until
//   GROUP BY index2, blob1, blob2
//   ORDER BY events DESC
//（AnalyticsEngineDataset / AnalyticsEngineDataPoint 为本仓 ambient 全局类型，无需 import。）

/** 与其余 CACHE_AE 遥测命名空间隔离的 Flow 容量不可用遥测索引。 */
export const FLOW_CAP_TELEMETRY_INDEX = "__flow_cap";

/** 预留失败（reserveFlowClick）与退还失败（releaseFlowClick）分开计数，避免混淆故障面。 */
export type FlowCapUnavailableReason = "reserve_unavailable" | "release_unavailable";

export interface FlowCapUnavailableRecord {
  campaignId: string | null;
  flowId: string | null;
  reason: FlowCapUnavailableReason;
  /** 断言时刻（ms）；小时桶由 at 派生。 */
  at: number;
}

const FLOW_CAP_TELEMETRY_WINDOW_MS = 60_000;
const FLOW_CAP_TELEMETRY_MAX_KEYS = 2_048;
const flowCapTelemetryAt = new Map<string, number>();

/** 仅在测试中重置进程内 60s 限频闸门（避免用例间互相吞点）。 */
export function resetFlowCapTelemetryForTest(): void {
  flowCapTelemetryAt.clear();
}

/** 60s 限频闸门：同一 (campaignId, flowId, reason) 每窗口只放行一条 AE 点。 */
function shouldEmitFlowCapTelemetry(
  campaignId: string | null | undefined,
  flowId: string | null | undefined,
  reason: FlowCapUnavailableReason,
  nowMs: number,
): boolean {
  const key = `${campaignId || "__unknown__"}:${flowId || "__unknown__"}:${reason}`;
  const last = flowCapTelemetryAt.get(key);
  if (last !== undefined && nowMs - last < FLOW_CAP_TELEMETRY_WINDOW_MS) return false;
  if (flowCapTelemetryAt.size >= FLOW_CAP_TELEMETRY_MAX_KEYS) {
    const oldest = flowCapTelemetryAt.keys().next().value;
    if (oldest !== undefined) flowCapTelemetryAt.delete(oldest);
  }
  flowCapTelemetryAt.set(key, nowMs);
  return true;
}

/** 编码为 AE datapoint（indexes=[命名空间, reason]；doubles=[at]；blobs=[campaignId, flowId]）。 */
export function encodeFlowCapUnavailablePoint(record: FlowCapUnavailableRecord) {
  return {
    indexes: [FLOW_CAP_TELEMETRY_INDEX, record.reason],
    doubles: [record.at],
    blobs: [String(record.campaignId ?? ""), String(record.flowId ?? "")],
  };
}

/** 非阻塞写一条容量不可用遥测点到 AE；dataset 缺失/无 writeDataPoint 时静默跳过（不拖累热路径）。
 *  **绝不抛出**：写失败/编码异常都被吞掉（遥测是 best-effort，永远不得破坏点击热路径）。 */
export function writeFlowCapUnavailablePoint(
  ae: AnalyticsEngineDataset | undefined,
  record: FlowCapUnavailableRecord,
): void {
  if (!ae || typeof ae.writeDataPoint !== "function") return;
  try {
    ae.writeDataPoint(encodeFlowCapUnavailablePoint(record));
  } catch {
    /* 遥测写入失败/数据集未供应：静默丢弃，绝不向上抛出影响点击响应。 */
  }
}

/** 受限频保护的遥测入口：AE 缺失时不消耗限频窗口；返回是否真正写出（供测试/调用方观测）。
 *  仍为同步非阻塞、绝不 await、绝不抛错。 */
export function emitFlowCapUnavailablePoint(
  ae: AnalyticsEngineDataset | undefined,
  record: FlowCapUnavailableRecord,
): boolean {
  if (!ae || typeof ae.writeDataPoint !== "function") return false;
  if (!shouldEmitFlowCapTelemetry(record.campaignId, record.flowId, record.reason, record.at)) return false;
  writeFlowCapUnavailablePoint(ae, record);
  return true;
}
