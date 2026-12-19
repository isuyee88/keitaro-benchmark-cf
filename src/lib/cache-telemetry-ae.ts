// cache-telemetry-ae.ts —— #933 命中率持久化：把划分层缓存判定（hit/miss/bypass + 来源层）写入 AE，
// 供按小时聚合出命中率曲线（#720 门禁的「连续 7 天可查」证据）。镜像 ae.ts / progression-ae.ts 的非阻塞模式。
//
// 索引隔离：先复用现有 CLICK_AE 绑定，但用独立 `indexes[0] = "__cache"` 命名空间，与点击 AE 查询隔离；
// 后续需要独立物理数据集时再拆 binding（本层不依赖）。
// writeDataPoint 非阻塞，**不得 await**（避免拖慢热路径）。
// （AnalyticsEngineDataset / AnalyticsEngineDataPoint 为本仓 ambient 全局类型，无需 import，见 progression-ae.ts。）

/** 与点击 AE 查询隔离的缓存遥测索引命名空间。 */
export const CACHE_TELEMETRY_INDEX = "__cache";

export interface CacheOutcomeRecord {
  layer: string;
  outcome: "hit" | "miss" | "bypass";
  /** 来源层：memo / cache / kv / d1（来源层细分，#933 §2）。 */
  cohort: string;
  /** 断言时刻（ms）；小时桶由 at 派生，避免缩小窗口刷高。 */
  at: number;
}

/** 编码为 AE datapoint（单 index `[命名空间]` 满足 Cloudflare AE 限制；doubles=[at]；blobs=[outcome, cohort, layer]）。 */
export function encodeCacheOutcomePoint(record: CacheOutcomeRecord) {
  return {
    indexes: [CACHE_TELEMETRY_INDEX],
    doubles: [record.at],
    blobs: [record.outcome, record.cohort, record.layer],
  };
}

/** 非阻塞写一条缓存判定点到 AE；dataset 缺失/无 writeDataPoint 时静默跳过（不拖累热路径）。
 *  **绝不抛出**：写失败/编码异常记录结构化告警后吞掉（telemetry 是 best-effort，永远不得破坏点击热路径）。 */
export function writeCacheOutcomePoint(ae: AnalyticsEngineDataset | undefined, record: CacheOutcomeRecord): void {
  if (!ae || typeof ae.writeDataPoint !== "function") return;
  try {
    ae.writeDataPoint(encodeCacheOutcomePoint(record));
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "cache_telemetry_ae_write_failed",
        layer: record.layer,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}

/** 兼容只读快照之外的记录累计：命中率分母（hit+miss）与 d1 回源，供管理员快速判断。 */
export function cacheOutcomeBrief(record: CacheOutcomeRecord): string {
  const { layer, outcome, cohort } = record;
  return `${layer}:${outcome}:${cohort || "-"}`;
}
