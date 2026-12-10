// lib/slo.ts —— #1196 SLO/错误预算只读基线。
// 只读聚合已有 AE/D1 数据，不新增采样、不写路径、不改业务逻辑。
// 三组最小 SLI：
//   - click_p95_ms          302 首跳 P95（读 CLICK_AE d7=bridgeTimeMs × d11=302）
//   - cache_hit_pct         缓存命中率（读 CACHE_AE __cache 命名空间，复用 cache-hitrate-query）
//   - rollup_freshness_ms   最新成功 Rollup 的 age（读 rollup_runs ok=1）
// 判定纯函数 `evaluateSlo` 与阈值解耦，便于单测构造指标值→判定。
import type { Env } from "../types";
import { queryReport } from "./report";
import { BLOCKED_INDEX_EXCLUSION, clickAeDataset, clickAeTable } from "./ae-dataset";
import { queryCacheHitRatePersisted } from "./cache-hitrate-query";
import { queryOne } from "../infra/db";

/** 默认 SLO 观测窗口：24h（与既有 CACHE_AE 命中率聚合一致）。 */
export const SLO_WINDOW_MS = 24 * 3600_000;

// ---------------------------------------------------------------------------
// 判定纯函数
// ---------------------------------------------------------------------------

/** upper=越大越差（P95 延迟 / 新鲜度 age 等）；lower=越小越差（命中率等，按 0..100 百分制）。 */
export type SloDirection = "upper" | "lower";
export type SloStatus = "ok" | "breached" | "no-data";

export interface SloBudget {
  /** 预算总量（upper=target；lower=100-target 的坏侧量）。 */
  allowed: number;
  /** 已消耗（upper=current；lower=100-current）。 */
  spent: number;
  /** 余额：(allowed-spent)/allowed ∈ (−∞,1]；1=满、0=临界、负=超支；allowed=0 时 null。 */
  balance: number | null;
}

export interface SloItemResult {
  id: string;
  label: string;
  unit: string;
  /** 当前测量值；数据不可得（AE 缺失/超时/无水位）时为 null。 */
  current: number | null;
  target: number;
  ok: boolean;
  breached: boolean;
  status: SloStatus;
  errorBudget: SloBudget;
}

/**
 * 把「当前测量值」与「env 阈值」比较成 SLO 判定。纯函数、无 IO。
 * current=null（无数据）→ status=no-data、ok=false、breached=false（不当作真实违约）。
 */
export function evaluateSlo(params: {
  id: string;
  label: string;
  unit: string;
  current: number | null;
  target: number;
  direction: SloDirection;
}): SloItemResult {
  const { id, label, unit, current, target, direction } = params;
  const finite = current !== null && Number.isFinite(current) && Number.isFinite(target);
  if (!finite) {
    return {
      id,
      label,
      unit,
      current,
      target,
      ok: false,
      breached: false,
      status: "no-data",
      errorBudget: { allowed: 0, spent: 0, balance: null },
    };
  }
  const ok = direction === "upper" ? current <= target : current >= target;
  let allowed: number;
  let spent: number;
  let balance: number | null;
  if (direction === "upper") {
    allowed = target;
    spent = current;
    balance = target > 0 ? (target - current) / target : null;
  } else {
    allowed = 100 - target;
    spent = Math.max(0, 100 - current);
    balance = allowed > 0 ? (allowed - spent) / allowed : null;
  }
  return {
    id,
    label,
    unit,
    current,
    target,
    ok,
    breached: !ok,
    status: ok ? "ok" : "breached",
    errorBudget: { allowed, spent, balance },
  };
}

// ---------------------------------------------------------------------------
// 指标采集（只读，失败降级返回 current=null，绝不阻断读取）
// ---------------------------------------------------------------------------

/** 302 首跳 P95（ms）与样本量：读 CLICK_AE 中 d11=302 点击的 d7=bridgeTimeMs。 */
export async function query302P95Ms(
  env: Env,
  windowMs = SLO_WINDOW_MS,
  now = Date.now(),
): Promise<{ p95: number | null; total: number }> {
  if (typeof env.ANALYTICS_SQL?.query !== "function") return { p95: null, total: 0 };
  const since = new Date(now - windowMs).toISOString();
  const until = new Date(now).toISOString();
  try {
    const rows = await queryReport<Record<string, unknown>>(env.ANALYTICS_SQL, {
      sql: `SELECT
              quantileExactWeighted(0.95)(double7, _sample_interval) AS p95,
              COUNT() AS total
            FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
            WHERE double11 = 302 AND ${BLOCKED_INDEX_EXCLUSION}
              AND timestamp >= $since AND timestamp < $until`,
      params: { since, until },
    });
    const row = rows[0];
    const p95 = row && row.p95 != null ? Number(row.p95) : null;
    return { p95: Number.isFinite(p95 as number) ? (p95 as number) : null, total: Number(row?.total ?? 0) };
  } catch {
    return { p95: null, total: 0 };
  }
}

/** 缓存命中率（%，0..100）；复用 CACHE_AE 24h 持久化聚合；无数据返回 hitPct=null。 */
export async function queryCacheHitSlo(
  env: Env,
  windowMs = SLO_WINDOW_MS,
  now = Date.now(),
): Promise<{ hitPct: number | null; hits: number; misses: number }> {
  const persisted = await queryCacheHitRatePersisted(env, windowMs, now);
  if (!persisted || persisted.hitRate === null) return { hitPct: null, hits: 0, misses: 0 };
  return { hitPct: Number((persisted.hitRate * 100).toFixed(2)), hits: persisted.hits, misses: persisted.misses };
}

/** 最新成功 Rollup 的新鲜度 age（ms）；无 ok=1 水位时返回 ageMs=null。 */
export async function queryRollupFreshnessMs(
  env: Env,
  now = Date.now(),
): Promise<{ ageMs: number | null; watermarkHour: string | null }> {
  try {
    const latest = await queryOne<{ hour_utc: string }>(
      env.DB,
      "SELECT hour_utc FROM rollup_runs WHERE ok = 1 ORDER BY hour_utc DESC LIMIT 1",
    );
    if (!latest?.hour_utc) return { ageMs: null, watermarkHour: null };
    const watermarkMs = Date.parse(latest.hour_utc);
    if (!Number.isFinite(watermarkMs)) return { ageMs: null, watermarkHour: latest.hour_utc };
    return { ageMs: Math.max(0, now - watermarkMs), watermarkHour: latest.hour_utc };
  } catch {
    return { ageMs: null, watermarkHour: null };
  }
}
