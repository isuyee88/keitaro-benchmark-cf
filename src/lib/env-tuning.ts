/**
 * env-tuning.ts —— Worker 运行时可调参数单一解析入口。
 *
 * 所有缓存 TTL、选择器新鲜度窗口、报表时间分桶、通知缓存、Rollup 新鲜度 SLO 与 Cron 隔离超时
 * 均支持在 Cloudflare Workers 控制台「设置 → 变量和机密」中直接覆盖，无需改代码或重新发布。
 * 任何缺失/非数字/越界值均安全回退到经过压测验证的默认值。
 */
import type { Env } from "../types";

export function parseEnvInt(raw: string | number | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

/** 1. 配置版本/代次选择器 isolate memo 重读间隔（ms），默认 5000ms（5s），允许 500..60000ms。 */
export function configSelectorMemoMs(env?: Partial<Pick<Env, "CONFIG_SELECTOR_MEMO_MS">>): number {
  return parseEnvInt(env?.CONFIG_SELECTOR_MEMO_MS, 5_000, 500, 60_000);
}

/** 2. 报表即时缓存 TTL（s），默认 120s，允许 10..3600s。 */
export function reportCacheTtlSeconds(env?: Partial<Pick<Env, "REPORT_CACHE_TTL">>): number {
  return parseEnvInt(env?.REPORT_CACHE_TTL, 120, 10, 3_600);
}

/** 3. 统计概览缓存 TTL（s），默认 60s，允许 10..1800s。 */
export function statsCacheTtlSeconds(env?: Partial<Pick<Env, "STATS_CACHE_TTL">>): number {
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

/** 8. Rollup 新鲜度 SLO 阈值（小时），默认 3h，允许 1..72h。 */
export function rollupFreshnessSloHours(env?: Partial<Pick<Env, "ROLLUP_FRESHNESS_SLO_HOURS">>): number {
  return parseEnvInt(env?.ROLLUP_FRESHNESS_SLO_HOURS, 3, 1, 72);
}

/** 9. Rollup 每次回看重算的完整小时数，默认 3h，允许 1..24h。 */
export function rollupLookbackHours(env?: Partial<Pick<Env, "ROLLUP_LOOKBACK_HOURS">>): number {
  return parseEnvInt(env?.ROLLUP_LOOKBACK_HOURS, 3, 1, 24);
}

/** 10. Cron 单子任务超时隔离上限（ms），默认 20000ms，允许 3000..60000ms。 */
export function cronTaskTimeoutMs(env?: Partial<Pick<Env, "CRON_TASK_TIMEOUT_MS">>): number {
  return parseEnvInt(env?.CRON_TASK_TIMEOUT_MS, 20_000, 3_000, 60_000);
}

/** 11. Offer 容量高水位（用量 ≥90%）动态收窄缓存 TTL（ms），默认 15000ms（15s），允许 3..300s。 */
export function capacityHighWatermarkTtlMs(env?: Partial<Pick<Env, "CAPACITY_HIGH_WATERMARK_TTL_SEC">>): number {
  return parseEnvInt(env?.CAPACITY_HIGH_WATERMARK_TTL_SEC, 15, 3, 300) * 1000;
}

/** 12. Flow limit_clicks 已满熔断 isolate memo 时长（ms），默认 5000ms，允许 0..60000ms（0=关闭）。 */
export function flowCapExhaustedMemoMs(env?: Partial<Pick<Env, "FLOW_CAP_EXHAUSTED_MEMO_MS">>): number {
  return parseEnvInt(env?.FLOW_CAP_EXHAUSTED_MEMO_MS, 5_000, 0, 60_000);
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

/** #D-C 首批：Flow 点击计数缓存 TTL（ms，默认 5000）。 */
export function flowClickCountTtlMs(env?: Partial<Pick<Env, "FLOW_CLICK_COUNT_TTL_MS">>): number {
  return parseEnvInt(env?.FLOW_CLICK_COUNT_TTL_MS, 5_000, 1_000, 60_000);
}
/** #D-C 首批：IP 声誉代际指针 memo 重读间隔（ms，默认 60000）。 */
export function ipdbGenerationTtlMs(env?: Partial<Pick<Env, "IPDB_GENERATION_TTL_MS">>): number {
  return parseEnvInt(env?.IPDB_GENERATION_TTL_MS, 60_000, 5_000, 3_600_000);
}
/** #D-C 首批：IP 声誉 ASN/运营商缺失重查间隔（ms，默认 15000）。 */
export function ipdbAsnMissingTtlMs(env?: Partial<Pick<Env, "IPDB_ASN_MISSING_TTL_MS">>): number {
  return parseEnvInt(env?.IPDB_ASN_MISSING_TTL_MS, 15_000, 1_000, 300_000);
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
