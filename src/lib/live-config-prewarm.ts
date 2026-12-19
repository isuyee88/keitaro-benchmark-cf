// live-config-prewarm.ts —— Cron 定时预热 active Campaign 的 live-config（#perf-P0-B）。
//
// 背景（2026-12-08 实测）：生产点击中 6% 走 `cfgSrc=d1`（配置 + 容量同时回源 D1），workerMs
// p50=1076ms、p95=2152ms——这一小段尾部直接决定了整体 P95（200 条样本 P95=728ms）。
// 根因是冷 isolate 的 KV 内容键缺失时回源 D1，而生产 D1 在 WNAM（美西），APAC colo 跨太平洋。
//
// 方案：每 5 分钟把 active Campaign 的最新配置从 D1 primary 读出，预写进 KV + Cache API + L1 快照，
// 使真实点击不再需要回源 D1。**不**改代次、不触发失效——只是把当前代次下的内容刷新到最新。
//
// 用量护栏：
// - 只预热 `state='active' AND archived_at IS NULL` 的 Campaign，且受 CONFIG_PREWARM_MAX_CAMPAIGNS 限制；
// - 开关 CONFIG_PREWARM_ENABLED=off 可随时停（保存时预热不受影响）；
// - 单个 Campaign 失败只计数不抛错，绝不阻断 Cron 后续任务。
import type { Env } from "../types";
import { queryAll } from "../infra/db";
import { configPrewarmActiveWindowHours, configPrewarmEnabled, configPrewarmMaxCampaigns } from "./env-tuning";
import {
  prewarmCampaignLiveConfig,
  readPrewarmCursor,
  readVersionForInvalidation,
  writePrewarmCursor,
} from "./live-config-cache";

/** 单轮 Cron 预热并发上限：既把 50 个 Campaign 的串行墙钟压缩 ~5x，又避免打爆 D1/KV 并发配额。 */
const PREWARM_CONCURRENCY = 5;

export interface PrewarmResult {
  /** 本轮扫描到的 active Campaign 数（受 max 限制）。 */
  attempted: number;
  /** 成功预热（选择器可用且写入完成）。 */
  warmed: number;
  /** 预热抛错。 */
  failed: number;
  /** 选择器不可用 / 无 DB 等原因跳过。 */
  skipped: number;
}

function normalizeCursorParam(afterId: string | null): number | string | null {
  if (!afterId) return null;
  const trimmed = afterId.trim();
  if (!trimmed) return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
}

/** 读取本轮要预热的 active Campaign id 列表（按 id 升序，支持游标轮转防尾部饿死）。 */
async function listActiveCampaignIds(env: Env, max: number, afterId: string | null = null): Promise<string[]> {
  if (!env.DB) return [];
  const cursor = normalizeCursorParam(afterId);
  const sql =
    cursor !== null
      ? "SELECT id FROM campaigns WHERE state = 'active' AND archived_at IS NULL AND id > ? ORDER BY id LIMIT ?"
      : "SELECT id FROM campaigns WHERE state = 'active' AND archived_at IS NULL ORDER BY id LIMIT ?";
  const params = cursor !== null ? [cursor, max] : [max];
  const rows = await queryAll<{ id: string | number }>(env.DB, sql, params);
  return rows.map((r) => String(r.id)).filter((id) => id.length > 0);
}

/**
 * 按活跃窗口筛选 active Campaign（最近 N 小时有点击/转化或最近更新/创建）；
 * 若缺少 click_stats_hourly / conversions / updated_at 等查询失败，调用方安全回退全量 active 查询。
 */
async function listWindowedActiveCampaignIds(
  env: Env,
  max: number,
  windowHours: number,
  nowMs: number,
  afterId: string | null = null,
): Promise<string[]> {
  if (!env.DB) return [];
  const cutoffIso = new Date(nowMs - windowHours * 3_600_000).toISOString();
  const cursor = normalizeCursorParam(afterId);
  const cursorClause = cursor !== null ? "AND c.id > ?" : "";
  const params =
    cursor !== null ? [cursor, cutoffIso, cutoffIso, cutoffIso, max] : [cutoffIso, cutoffIso, cutoffIso, max];
  const rows = await queryAll<{ id: string | number }>(
    env.DB,
    `SELECT c.id
     FROM campaigns c
     WHERE c.state = 'active'
       AND c.archived_at IS NULL
       ${cursorClause}
       AND (
         c.updated_at >= ?
         OR EXISTS (
           SELECT 1 FROM click_stats_hourly h
           WHERE h.campaign_id = CAST(c.id AS TEXT) AND h.hour_utc >= ? AND h.clicks > 0
           LIMIT 1
         )
         OR EXISTS (
           SELECT 1 FROM conversions cv
           WHERE cv.campaign_id = CAST(c.id AS TEXT) AND cv.created_at >= ?
           LIMIT 1
         )
       )
     ORDER BY c.id
     LIMIT ?`,
    params,
  );
  return rows.map((r) => String(r.id)).filter((id) => id.length > 0);
}

async function queryCampaignBatch(
  env: Env,
  max: number,
  windowHours: number,
  nowMs: number,
  afterId: string | null,
): Promise<string[]> {
  if (windowHours <= 0) return listActiveCampaignIds(env, max, afterId);
  try {
    return await listWindowedActiveCampaignIds(env, max, windowHours, nowMs, afterId);
  } catch {
    return listActiveCampaignIds(env, max, afterId);
  }
}

async function fetchPrewarmBatchWithRotation(
  env: Env,
  max: number,
  windowHours: number,
  nowMs: number,
  afterId: string | null,
): Promise<{ ids: string[]; nextCursor: string | null }> {
  let ids = await queryCampaignBatch(env, max, windowHours, nowMs, afterId);
  if (ids.length === 0 && afterId !== null) {
    // 游标已越过末尾，立即回绕到头部，不浪费本轮 Cron 周期
    ids = await queryCampaignBatch(env, max, windowHours, nowMs, null);
  }
  const nextCursor = ids.length >= max ? (ids[ids.length - 1] ?? null) : null;
  return { ids, nextCursor };
}

/**
 * 预热全部 active Campaign 的 live-config。永不抛错（单个失败只计数），
 * 调用方仍应按 Cron 惯例用 runWithTimeout 隔离。
 */
export async function prewarmActiveCampaignConfigs(
  env: Env,
  opts: { maxCampaigns?: number; activeWindowHours?: number; nowMs?: number } = {},
): Promise<PrewarmResult> {
  const result: PrewarmResult = { attempted: 0, warmed: 0, failed: 0, skipped: 0 };
  if (!configPrewarmEnabled(env) || !env.DB) return result;
  const max = opts.maxCampaigns ?? configPrewarmMaxCampaigns(env);
  const windowHours = opts.activeWindowHours ?? configPrewarmActiveWindowHours(env);
  const nowMs = opts.nowMs ?? Date.now();
  const afterId = await readPrewarmCursor(env);
  let ids: string[];
  let nextCursor: string | null;
  try {
    ({ ids, nextCursor } = await fetchPrewarmBatchWithRotation(env, max, windowHours, nowMs, afterId));
  } catch {
    return result;
  }
  if (nextCursor !== null) {
    await writePrewarmCursor(env, nextCursor);
  } else if (afterId !== null) {
    await writePrewarmCursor(env, null);
  }
  result.attempted = ids.length;
  if (ids.length === 0) return result;
  const version = await readVersionForInvalidation(env);
  if (!version) {
    result.skipped = ids.length;
    return result;
  }
  let nextIndex = 0;
  const workerCount = Math.min(PREWARM_CONCURRENCY, ids.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < ids.length) {
        const campaignId = ids[nextIndex];
        nextIndex += 1;
        if (!campaignId) continue;
        try {
          const outcome = await prewarmCampaignLiveConfig(env, campaignId, {
            version,
            skipIfKvPresent: true,
          });
          if (outcome === "written") result.warmed += 1;
          else if (outcome === "failed") result.failed += 1;
          else result.skipped += 1;
        } catch {
          result.failed += 1;
        }
      }
    }),
  );
  return result;
}
