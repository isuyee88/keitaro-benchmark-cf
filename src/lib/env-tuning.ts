/**
 * env-tuning.ts —— Worker 运行时可调参数单一解析入口。
 *
 * 所有缓存 TTL、选择器新鲜度窗口、报表时间分桶、通知缓存、Rollup 新鲜度 SLO 与 Cron 隔离超时
 * 均支持在 Cloudflare Workers 控制台「设置 → 变量和机密」中直接覆盖，无需改代码或重新发布。
 * 任何缺失/非数字/越界值均安全回退到经过压测验证的默认值。
 */
import type { Env } from "../types";
import { getRuntimeTunablesSync } from "./runtime-tunables";
import { CACHE_L0_TTL_MS } from "./tiered-cache";

export function parseEnvInt(raw: string | number | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

/**
 * 保留小数的数值解析（不取整；越界/非有限回退默认）。用于命中率等需要 0.1 精度的小数阈值。
 */
export function parseEnvNumber(raw: string | number | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (n < min || n > max) return fallback;
  return n;
}

/** #1746 E-1：跨 env-tuning 与 v1-runtime-config 共享的权威默认阈值常量（SSOT）。 */
export const DEFAULT_SLO_CLICK_P95_MS = 200;
export const DEFAULT_SLO_CACHE_HIT_PCT = 99.5;
export const DEFAULT_CONFIG_SELECTOR_MEMO_MS = 5_000;
export const DEFAULT_REPORT_CACHE_TTL_SEC = 120;
export const DEFAULT_CAPACITY_HIGH_WATERMARK_TTL_SEC = 15;

/** #1196 SLO：302 首跳 P95 阈值（ms，默认 200，允许 50..5000）。 */
export function sloClickP95Ms(env?: Partial<Pick<Env, "SLO_CLICK_P95_MS">>): number {
  return parseEnvInt(env?.SLO_CLICK_P95_MS, DEFAULT_SLO_CLICK_P95_MS, 50, 5_000);
}

/** #1196 SLO：缓存命中率目标（%，默认 99.5，允许 0..100）。 */
export function sloCacheHitPct(env?: Partial<Pick<Env, "SLO_CACHE_HIT_PCT">>): number {
  return parseEnvNumber(env?.SLO_CACHE_HIT_PCT, DEFAULT_SLO_CACHE_HIT_PCT, 0, 100);
}

/** #1196 SLO：Rollup 新鲜度阈值（ms，默认 3h=10_800_000，允许 60_000..90 天）。 */
export function sloRollupFreshnessMs(env?: Partial<Pick<Env, "SLO_ROLLUP_FRESHNESS_MS">>): number {
  return parseEnvInt(env?.SLO_ROLLUP_FRESHNESS_MS, 3 * 3_600_000, 60_000, 90 * 24 * 3_600_000);
}

/**
 * 18. live-config / Landing **内容键** KV 读的边缘缓存 TTL（秒），默认 3600s，允许 30..2_592_000s（30 天）。
 *
 * 依据 Cloudflare 官方文档：KV `get()` 结果默认就在访问它的边缘位置缓存 60 秒且无法关闭；
 * `cacheTtl` 只能调长（最小 30）。内容键名已含 version+epoch，新版本=新 key，因此把 cacheTtl 调长
 * **不引入新陈旧**（只沉淀旧 key），且能显著降低「低访问量 colo 在 TTL 到期后的二次回源」——
 * 陈旧上界仍由选择器（version/epoch，selector 边缘缓存 30s + 5s isolate memo）决定，与本值无关。
 */
/**
 * Cloudflare KV `get({cacheTtl})` 的工程安全上限（秒）：
 * Cloudflare 官方文档上限为 `Number.MAX_SAFE_INTEGER`（最小 30、默认 60），本项目保持 86400s（24h）
 * 作为工程安全上限，防止误配过大导致跨日陈旧或配额异常；另外 Cache API (`caches.open`) 不原生支持
 * HTTP `stale-while-revalidate` 指令，故 SWR 由 Worker 应用层在 `live-config-cache.ts` 实现。
 */
export const KV_EDGE_CACHE_TTL_MAX_SEC = 86_400;

export function contentKvCacheTtlSeconds(env?: Partial<Pick<Env, "CLICK_CONFIG_KV_CACHE_TTL_SEC">>): number {
  // #1187（2026-12-10）：必须夹到平台上限。此前配置写 2592000（30 天）→ 超过 86400 上限被平台忽略，
  // 实际退回默认 60s，使「内容键 30 天边缘缓存」从未生效：低流量 colo 每 >60s 就回中心，
  // 实测 /c/64 冷击 worker=376ms 其中 ipdb=365ms，而随后连打仅 10–26ms。
  const tuned = getRuntimeTunablesSync()?.contentKvCacheTtlSeconds;
  if (tuned !== undefined) return Math.min(KV_EDGE_CACHE_TTL_MAX_SEC, tuned);
  return Math.min(KV_EDGE_CACHE_TTL_MAX_SEC, parseEnvInt(env?.CLICK_CONFIG_KV_CACHE_TTL_SEC, 3_600, 30, 2_592_000));
}

/**
 * 19. 选择器（version / campaign epoch）KV 读的**边缘缓存** TTL（秒），默认 0=不启用（保持现状）。
 * 启用（如 30）后，冷 colo 首次读 selector 可命中 KV 边缘缓存，把 kv 挡从「2 次中心往返」降到 ~1 次
 *（P50 281→~150ms 量级）。代价：编辑后该 colo 的 selector 最多陈旧该值（≤30s/≤配置值），
 * 之后版本键变化并回填——与你「低更新频率、可容忍旧值」的前提一致，且远小于 1 分钟同步要求。
 * 允许 0 或 30..300；0=关闭即完全回滚到现状。
 */
export function selectorEdgeCacheTtlSeconds(env?: Partial<Pick<Env, "CONFIG_SELECTOR_EDGE_TTL_SEC">>): number {
  const tuned = getRuntimeTunablesSync()?.selectorEdgeTtlSeconds;
  if (tuned !== undefined) return tuned >= 30 ? tuned : 0;
  const raw = parseEnvInt(env?.CONFIG_SELECTOR_EDGE_TTL_SEC, 0, 0, 300);
  return raw >= 30 ? raw : 0;
}

/** 1. 配置版本/代次选择器 isolate memo 重读间隔（ms），默认 5000ms（5s），允许 500..60000ms。 */
export function configSelectorMemoMs(env?: Partial<Pick<Env, "CONFIG_SELECTOR_MEMO_MS">>): number {
  // 运行时调参（Flagship）优先：与 env 同名变量，改值即验证、无需重部署。
  const tuned = getRuntimeTunablesSync()?.configSelectorMemoMs;
  if (tuned !== undefined) return tuned;
  return parseEnvInt(env?.CONFIG_SELECTOR_MEMO_MS, DEFAULT_CONFIG_SELECTOR_MEMO_MS, 500, 60_000);
}

/**
 * 1b. 选择器（version/epoch）SWR 宽限期（秒），默认 30s，允许 0..300s；0=关闭即严格同步回源（一键回滚）。
 * Cache API 不原生支持 HTTP header 的 `stale-while-revalidate` 指令，由 Worker 应用层实现：
 * memo 过期后若仍在 `CONFIG_SELECTOR_MEMO_MS + CONFIG_SELECTOR_SWR_SEC * 1000` 宽限期内且具备 `defer`，
 * 0ms 返回旧值并通过 `waitUntil` 后台刷新；超窗或无 `defer` 时同步 await KV。
 */
export function configSelectorSwrSeconds(env?: Partial<Pick<Env, "CONFIG_SELECTOR_SWR_SEC">>): number {
  const tuned = getRuntimeTunablesSync()?.configSelectorSwrSeconds;
  if (tuned !== undefined) return tuned;
  return parseEnvInt(env?.CONFIG_SELECTOR_SWR_SEC, 30, 0, 300);
}

/**
 * 14. 点击热路径 colo-local L1 快照开关：默认 on；设 off/0/false 立即回到权威路径
 * （KV 选择器 → epoch 分片内容 → D1），即零陈旧窗口的一键回滚。
 */
export function configL1SnapshotEnabled(env?: Partial<Pick<Env, "CLICK_CONFIG_L1_SNAPSHOT">>): boolean {
  const raw = String(env?.CLICK_CONFIG_L1_SNAPSHOT ?? "on")
    .trim()
    .toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0");
}

/**
 * 15. L1 快照条目 TTL（s），默认 3600，允许 5..2_592_000（30 天）。
 * 仅作「该 colo 完全没有后续点击」时的兜底上界；实际陈旧窗口由后台重验决定（见 live-config-l1.ts）。
 * 调长让低访问量 colo 的 L1 存续更久（版本化后旧快照不会命中新点击；长时间无点击也不产生回源）。
 */
export function configL1SnapshotTtlSeconds(env?: Partial<Pick<Env, "CLICK_CONFIG_L1_TTL_SEC">>): number {
  return parseEnvInt(env?.CLICK_CONFIG_L1_TTL_SEC, 3_600, 5, 2_592_000);
}

/** 16. Cron live-config 预热开关：默认 on；设 off/0/false 停止定时预热（仍保留保存时预热）。 */
export function configPrewarmEnabled(env?: Partial<Pick<Env, "CONFIG_PREWARM_ENABLED">>): boolean {
  const raw = String(env?.CONFIG_PREWARM_ENABLED ?? "on")
    .trim()
    .toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0");
}

/** 17. Cron 每轮预热的 active campaign 数量上限，默认 50，允许 1..500（防 D1/KV 用量失控）。 */
export function configPrewarmMaxCampaigns(env?: Partial<Pick<Env, "CONFIG_PREWARM_MAX_CAMPAIGNS">>): number {
  return parseEnvInt(env?.CONFIG_PREWARM_MAX_CAMPAIGNS, 50, 1, 500);
}

/** 17b. Cron live-config 预热活跃窗口（小时），默认 24，允许 0..720；0=全量 active，>0 时仅预热最近 N 小时有点击/转化或最近更新的 active campaign。 */
export function configPrewarmActiveWindowHours(env?: Partial<Pick<Env, "CONFIG_PREWARM_ACTIVE_WINDOW_HOURS">>): number {
  return parseEnvInt(env?.CONFIG_PREWARM_ACTIVE_WINDOW_HOURS, 24, 0, 720);
}

/** 17c. Cron 转化维度 AE 兜底回填间隔（分钟），默认 5，允许 0..60；0=关闭，1=每次 tick，>1 按 UTC 分钟槽门控。 */
export function backfillConversionIntervalMinutes(
  env?: Partial<Pick<Env, "BACKFILL_CONVERSION_INTERVAL_MIN">>,
  overrideMinutes?: number,
): number {
  if (typeof overrideMinutes === "number" && Number.isFinite(overrideMinutes)) {
    return parseEnvInt(overrideMinutes, 5, 0, 60);
  }
  return parseEnvInt(env?.BACKFILL_CONVERSION_INTERVAL_MIN, 5, 0, 60);
}

/** 2. 报表即时缓存 TTL（s），默认 120s，允许 10..3600s。 */
export function reportCacheTtlSeconds(env?: Partial<Pick<Env, "REPORT_CACHE_TTL">>, overrideSeconds?: number): number {
  if (typeof overrideSeconds === "number" && Number.isFinite(overrideSeconds)) {
    return parseEnvInt(overrideSeconds, DEFAULT_REPORT_CACHE_TTL_SEC, 10, 3_600);
  }
  return parseEnvInt(env?.REPORT_CACHE_TTL, DEFAULT_REPORT_CACHE_TTL_SEC, 10, 3_600);
}

/** 3. 统计概览缓存 TTL（s），默认 60s，允许 10..1800s。 */
export function statsCacheTtlSeconds(env?: Partial<Pick<Env, "STATS_CACHE_TTL">>, overrideSeconds?: number): number {
  if (typeof overrideSeconds === "number" && Number.isFinite(overrideSeconds)) {
    return parseEnvInt(overrideSeconds, 60, 10, 1_800);
  }
  return parseEnvInt(env?.STATS_CACHE_TTL, 60, 10, 1_800);
}

/** 4. 范围报表（含今天实时段）缓存 TTL（s），默认 300s，允许 15..3600s。 */
export function rangeLiveCacheTtlSeconds(env?: Partial<Pick<Env, "RANGE_LIVE_CACHE_TTL">>): number {
  return parseEnvInt(env?.RANGE_LIVE_CACHE_TTL, 300, 15, 3_600);
}

/** 5. 范围报表（纯历史段长缓存）TTL（s），默认 3600s，允许 60..86400s。 */
export function rangeHistoricalCacheTtlSeconds(env?: Partial<Pick<Env, "RANGE_HISTORICAL_CACHE_TTL">>): number {
  return parseEnvInt(env?.RANGE_HISTORICAL_CACHE_TTL, 3_600, 60, 86_400);
}

/** 6. 报表缓存键时间分桶粒度（s），默认 60s（同分钟共享缓存键），允许 10..3600s。 */
export function reportCacheBucketSeconds(env?: Partial<Pick<Env, "REPORT_CACHE_BUCKET_SEC">>): number {
  return parseEnvInt(env?.REPORT_CACHE_BUCKET_SEC, 60, 10, 3_600);
}

/** 7. 通知中心边缘缓存 TTL（s），默认 30s，允许 5..600s。 */
export function notificationsCacheTtlSeconds(env?: Partial<Pick<Env, "NOTIFICATIONS_CACHE_TTL">>): number {
  return parseEnvInt(env?.NOTIFICATIONS_CACHE_TTL, 30, 5, 600);
}

/** Rollup 新鲜度 SLO 默认阈值（小时，SSOT）。 */
export const DEFAULT_ROLLUP_FRESHNESS_SLO_HOURS = 3;
/** Rollup 每次回看重算默认小时数（SSOT）。 */
export const DEFAULT_ROLLUP_LOOKBACK_HOURS = 3;
/** Cron 单子任务超时隔离默认上限（ms，SSOT）。 */
export const DEFAULT_CRON_TASK_TIMEOUT_MS = 20_000;

/** 8. Rollup 新鲜度 SLO 阈值（小时），默认 3h，允许 1..72h。 */
export function rollupFreshnessSloHours(env?: Partial<Pick<Env, "ROLLUP_FRESHNESS_SLO_HOURS">>): number {
  return parseEnvInt(env?.ROLLUP_FRESHNESS_SLO_HOURS, DEFAULT_ROLLUP_FRESHNESS_SLO_HOURS, 1, 72);
}

/** 9. Rollup 每次回看重算的完整小时数，默认 3h，允许 1..24h。 */
export function rollupLookbackHours(env?: Partial<Pick<Env, "ROLLUP_LOOKBACK_HOURS">>): number {
  return parseEnvInt(env?.ROLLUP_LOOKBACK_HOURS, DEFAULT_ROLLUP_LOOKBACK_HOURS, 1, 24);
}

/** #1191 D5：高增长 D1 表保留天数环境变量覆盖（默认 30/90/180/365 天，允许 1..3650 天）。 */
export function retentionDaysFromEnv(
  env?: Partial<
    Pick<
      Env,
      "RETENTION_ADMIN_LOGS_DAYS" | "RETENTION_CONTEXT_DAYS" | "RETENTION_STATUS_HISTORY_DAYS" | "RETENTION_ROLLUP_DAYS"
    >
  >,
): {
  admin_logs: number;
  conversion_click_context: number;
  conversion_status_history: number;
  click_stats_hourly: number;
} {
  return {
    admin_logs: parseEnvInt(env?.RETENTION_ADMIN_LOGS_DAYS, 30, 1, 3650),
    conversion_click_context: parseEnvInt(env?.RETENTION_CONTEXT_DAYS, 90, 1, 3650),
    conversion_status_history: parseEnvInt(env?.RETENTION_STATUS_HISTORY_DAYS, 180, 1, 3650),
    click_stats_hourly: parseEnvInt(env?.RETENTION_ROLLUP_DAYS, 365, 1, 3650),
  };
}

/** 10. Cron 单子任务超时隔离上限（ms），默认 20000ms，允许 3000..60000ms。 */
export function cronTaskTimeoutMs(env?: Partial<Pick<Env, "CRON_TASK_TIMEOUT_MS">>): number {
  return parseEnvInt(env?.CRON_TASK_TIMEOUT_MS, DEFAULT_CRON_TASK_TIMEOUT_MS, 3_000, 60_000);
}

/** 11. Offer 容量高水位（用量 ≥90%）动态收窄缓存 TTL（ms），默认 15000ms（15s），允许 3..300s。 */
export function capacityHighWatermarkTtlMs(env?: Partial<Pick<Env, "CAPACITY_HIGH_WATERMARK_TTL_SEC">>): number {
  const tuned = getRuntimeTunablesSync()?.capacityHighWatermarkTtlSeconds;
  if (tuned !== undefined) return tuned * 1000;
  return parseEnvInt(env?.CAPACITY_HIGH_WATERMARK_TTL_SEC, DEFAULT_CAPACITY_HIGH_WATERMARK_TTL_SEC, 3, 300) * 1000;
}
// #1187 D1 F3：容量「独立 cap 短 TTL」判定为**不新增** CAPACITY_SLOT_TTL_SEC（等价已有机制，避免重复造死开关）：
// 1) 近满（用量 ≥90%、未触顶）场景已被上方 capacityHighWatermarkTtlMs（默认 15s）覆盖——打满前的最后一段
//    缓存新鲜度已收窄到秒级，转满跃迁 ≤15s 即可察觉并触发 epoch bump 全网传播；
// 2) 关键事实：容量缓存（offer-capacity-cache.ts / capacity-cache-writeback.ts 的 Entry.value）**从不落 exhausted=true**——
//    触顶 Offer 在 resolveCapacityOffer 中要么走替代链（返回替代 Offer，exhausted=false）、要么无替代返回 null 被缓存。
//    因此一个只对 `capacity.exhausted` 生效的短 TTL 在读路径上永远不会生效，是空转的死开关；
// 3) 已触顶的 null（无替代拒绝）条目任何 TTL 下都保持拒绝（恢复靠写回 epoch bump 重新放行，不等 TTL），
//    故为 null 单独加短 TTL 也无收益。
// 结论：现有 CAPACITY_HIGH_WATERMARK_TTL_SEC 已是「容量条目快速失效」的等价机制，不重复造；如需更敏锐只需调小它。

/** 11b. Offer 容量缓存独立 TTL（秒，允许 5..300）；未设时返回 null 由调用方回退 CLICK_CONFIG_CACHE_TTL。 */
export function offerCapacityCacheTtlSeconds(env?: Partial<Pick<Env, "OFFER_CAPACITY_CACHE_TTL_SEC">>): number | null {
  const raw = env?.OFFER_CAPACITY_CACHE_TTL_SEC;
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  return parseEnvInt(raw, 30, 5, 300);
}

/** 12. Flow limit_clicks 已满熔断 isolate memo 时长（ms），默认 5000ms，允许 0..60000ms（0=关闭）。 */
export function flowCapExhaustedMemoMs(env?: Partial<Pick<Env, "FLOW_CAP_EXHAUSTED_MEMO_MS">>): number {
  return parseEnvInt(env?.FLOW_CAP_EXHAUSTED_MEMO_MS, 5_000, 0, 60_000);
}

/** 12b. Flow limit_clicks 在 UNIQUE_DO 不可用/报错时是否强制 fail-closed（on/1/true 开启，默认按降级态判定）。 */
export function flowCapFailClosed(env?: Partial<Pick<Env, "FLOW_CAP_FAIL_CLOSED">>): boolean {
  const raw = String(env?.FLOW_CAP_FAIL_CLOSED ?? "")
    .trim()
    .toLowerCase();
  return raw === "on" || raw === "1" || raw === "true";
}

export type ClickRawContextMode = "on" | "sample" | "off";

/** 13. 7 天点击原始上下文（ClickContextShard.putContext）采集模式：on（默认）| sample（10%）| off（仅保留 90 天归因）。 */
export function clickRawContextMode(env?: Partial<Pick<Env, "CLICK_RAW_CONTEXT_MODE">>): ClickRawContextMode {
  const raw = String(env?.CLICK_RAW_CONTEXT_MODE ?? "on")
    .trim()
    .toLowerCase();
  if (raw === "off" || raw === "false" || raw === "0") return "off";
  if (raw === "sample") return "sample";
  return "on";
}

/** 13b. 全局唯一性 DO（GLOBAL_UNIQUE_DO）开关：默认开；设为 off/false/0 跳过跨区 global 去重 RPC。 */
export function globalUniqueDoEnabled(env?: Partial<Pick<Env, "GLOBAL_UNIQUE_DO_MODE">>): boolean {
  const raw = String(env?.GLOBAL_UNIQUE_DO_MODE ?? "on")
    .trim()
    .toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0");
}

/** #D-C 首批：Flow 点击计数缓存 TTL（ms，默认 5000）。 */
export function flowClickCountTtlMs(env?: Partial<Pick<Env, "FLOW_CLICK_COUNT_TTL_MS">>): number {
  const tuned = getRuntimeTunablesSync()?.flowClickCountTtlMs;
  if (tuned !== undefined) return Math.max(1_000, Math.min(60_000, tuned));
  return parseEnvInt(env?.FLOW_CLICK_COUNT_TTL_MS, 5_000, 1_000, 60_000);
}

/**
 * 22. L0（isolate memo）TTL：Flagship `l0TtlMs` 优先，缺省 CACHE_L0_TTL_MS（15s），夹在 1s..60s。
 * 当前用于 click-kernel 编译快照的 L0；key 含 epoch，调长只延长旧代次在 isolate 内的复用，不引入可见陈旧。
 */
export function l0MemoTtlMs(): number {
  const tuned = getRuntimeTunablesSync()?.l0TtlMs;
  if (tuned !== undefined) return Math.max(1_000, Math.min(60_000, tuned));
  return CACHE_L0_TTL_MS;
}
/**
 * IP 声誉代际指针缓存 TTL（秒），默认 86400s（24 小时），允许 5..604800s；
 * 未设 IPDB_GENERATION_TTL_SEC 时，兼容读取旧毫秒变量 IPDB_GENERATION_TTL_MS / 1000。
 */
export function ipdbGenerationTtlSeconds(
  env?: Partial<Pick<Env, "IPDB_GENERATION_TTL_SEC" | "IPDB_GENERATION_TTL_MS">>,
): number {
  const tuned = getRuntimeTunablesSync()?.ipdbGenerationTtlSeconds;
  if (tuned !== undefined) return tuned;
  if (
    env?.IPDB_GENERATION_TTL_SEC !== undefined &&
    env.IPDB_GENERATION_TTL_SEC !== null &&
    env.IPDB_GENERATION_TTL_SEC !== ""
  ) {
    return parseEnvInt(env.IPDB_GENERATION_TTL_SEC, 86_400, 5, 604_800);
  }
  const legacyMs = env?.IPDB_GENERATION_TTL_MS;
  if (legacyMs !== undefined && legacyMs !== null && legacyMs !== "") {
    const n = Number(legacyMs);
    if (Number.isFinite(n)) {
      const sec = Math.round(n / 1000);
      if (sec >= 5 && sec <= 604_800) return sec;
    }
  }
  return 86_400;
}

/**
 * IP 声誉 ASN/运营商缺失重查间隔（秒），默认 15s，允许 1..86400s；
 * 未设 IPDB_ASN_MISSING_TTL_SEC 时，兼容读取旧毫秒变量 IPDB_ASN_MISSING_TTL_MS / 1000。
 */
export function ipdbAsnMissingTtlSeconds(
  env?: Partial<Pick<Env, "IPDB_ASN_MISSING_TTL_SEC" | "IPDB_ASN_MISSING_TTL_MS">>,
): number {
  if (
    env?.IPDB_ASN_MISSING_TTL_SEC !== undefined &&
    env.IPDB_ASN_MISSING_TTL_SEC !== null &&
    env.IPDB_ASN_MISSING_TTL_SEC !== ""
  ) {
    return parseEnvInt(env.IPDB_ASN_MISSING_TTL_SEC, 15, 1, 86_400);
  }
  const legacyMs = env?.IPDB_ASN_MISSING_TTL_MS;
  if (legacyMs !== undefined && legacyMs !== null && legacyMs !== "") {
    const n = Number(legacyMs);
    if (Number.isFinite(n)) {
      const sec = Math.round(n / 1000);
      if (sec >= 1 && sec <= 86_400) return sec;
    }
  }
  return 15;
}

/** IP 声誉分桶 Cache API 边缘缓存 TTL（秒），默认 86400s（24 小时），允许 60..604800s。 */
export function ipdbBucketCacheTtlSeconds(env?: Partial<Pick<Env, "IPDB_BUCKET_CACHE_TTL_SEC">>): number {
  const tuned = getRuntimeTunablesSync()?.ipdbBucketCacheTtlSeconds;
  if (tuned !== undefined) return tuned;
  return parseEnvInt(env?.IPDB_BUCKET_CACHE_TTL_SEC, 86_400, 60, 604_800);
}

/**
 * IPDB 桶读取模式（#IP-Rep-Opt）：
 *  - `flat`（默认）：扁平 CIDR 快照主路；主路未命中回退 D1 就近副本 → KV；
 *  - `d1`：D1 读复制就近副本 → KV；
 *  - `kv`：仅走 KV（现状，一键回退）。
 */
export type IpdbReadMode = "flat" | "d1" | "kv";
export function clickIpdbReadMode(env?: Partial<Pick<Env, "CLICK_IPDB_READ_MODE">>): IpdbReadMode {
  const raw = String(env?.CLICK_IPDB_READ_MODE ?? "flat")
    .trim()
    .toLowerCase();
  if (raw === "kv") return "kv";
  if (raw === "d1") return "d1";
  return "flat";
}

/** #D-C：慢请求日志阈值（ms，默认 1000，允许 100..10000）。 */
export function slowRequestLogMs(env?: Partial<Pick<Env, "SLOW_REQUEST_LOG_MS">>): number {
  return parseEnvInt(env?.SLOW_REQUEST_LOG_MS, 1_000, 100, 10_000);
}
/**
 * bot_enforce 冷 colo IPDB 同步等待预算（ms）：默认 0=strict（行为与现状一致，不降级判定）。
 * Flagship `botIpdbSyncBudgetMs`（0..1000 的 number）优先；否则读 env `BOT_IPDB_SYNC_BUDGET_MS`，
 * 有限数值夹到 0..1000，非数字回落默认 0。设为 >0 时仅 bot_enforce 且无 routing/execution 等待的点击
 * 最多等该预算，超时用便宜证据继续 302，IPDB 结果由 waitUntil 异步补齐 AE/DO。
 */
export function botIpdbSyncBudgetMs(env?: Partial<Pick<Env, "BOT_IPDB_SYNC_BUDGET_MS">>): number {
  const tuned = getRuntimeTunablesSync()?.botIpdbSyncBudgetMs;
  if (typeof tuned === "number" && Number.isFinite(tuned) && tuned >= 0 && tuned <= 1_000) return Math.round(tuned);
  const raw = env?.BOT_IPDB_SYNC_BUDGET_MS;
  if (raw === undefined || raw === null || raw === "") return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1_000, Math.round(n)));
}
/** #D-C：已封口历史点击列表缓存 TTL（秒，默认 3600，允许 60..86400）。 */
export function closedClicksCacheTtlSeconds(env?: Partial<Pick<Env, "CLOSED_CLICKS_CACHE_TTL">>): number {
  return parseEnvInt(env?.CLOSED_CLICKS_CACHE_TTL, 3_600, 60, 86_400);
}
export type ClickStateModeOverride = "auto" | "exact";

/** #1033 一键回滚开关：CLICK_STATE_MODE=exact 强制全量 exact 档；其余回落 auto。 */
export function clickStateModeOverride(env?: Partial<Pick<Env, "CLICK_STATE_MODE">>): ClickStateModeOverride {
  const raw = String(env?.CLICK_STATE_MODE ?? "auto")
    .trim()
    .toLowerCase();
  return raw === "exact" ? "exact" : "auto";
}

export type OutboundAttributionMode = "defer" | "sync";

/**
 * 20. 出站归因写入模式（#1187 / #1148）：
 * - `defer`（默认）：连同 `acquireClickAttributionStub`（SHA-256 分片哈希 + DO stub 获取）与 `putAttribution` RPC 整体放入 `waitUntil` 异步执行，302 响应路径零 DO 开销；
 * - `sync`：保留旧行为（响应前先 `acquireClickAttributionStub`，再 `defer` `putAttribution`），供一键回滚。
 */
export function outboundAttributionMode(
  env?: Partial<Pick<Env, "OUTBOUND_ATTRIBUTION_MODE">>,
): OutboundAttributionMode {
  const raw = String(env?.OUTBOUND_ATTRIBUTION_MODE ?? "defer")
    .trim()
    .toLowerCase();
  return raw === "sync" ? "sync" : "defer";
}

export function shouldCaptureRawClickContext(
  env: Partial<Pick<Env, "CLICK_RAW_CONTEXT_MODE">> | undefined,
  clickId: string,
): boolean {
  const mode = clickRawContextMode(env);
  if (mode === "on") return true;
  if (mode === "off") return false;
  let hash = 0;
  for (let i = 0; i < clickId.length; i++) hash = (hash * 31 + clickId.charCodeAt(i)) | 0;
  return Math.abs(hash) % 10 === 0;
}
