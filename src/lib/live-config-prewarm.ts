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
import { prewarmCampaignLiveConfig } from "./live-config-cache";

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

/** 读取本轮要预热的 active Campaign id 列表（按 id 升序，结果稳定便于排查）。 */
async function listActiveCampaignIds(env: Env, max: number): Promise<string[]> {
  if (!env.DB) return [];
  const rows = await queryAll<{ id: string | number }>(
    env.DB,
    "SELECT id FROM campaigns WHERE state = 'active' AND archived_at IS NULL ORDER BY id LIMIT ?",
    [max],
  );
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
): Promise<string[]> {
  if (!env.DB) return [];
  const cutoffIso = new Date(nowMs - windowHours * 3_600_000).toISOString();
  const rows = await queryAll<{ id: string | number }>(
    env.DB,
    `SELECT c.id
     FROM campaigns c
     WHERE c.state = 'active'
       AND c.archived_at IS NULL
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
    [cutoffIso, cutoffIso, cutoffIso, max],
  );
  return rows.map((r) => String(r.id)).filter((id) => id.length > 0);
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
  let ids: string[];
  try {
    if (windowHours > 0) {
      try {
        ids = await listWindowedActiveCampaignIds(env, max, windowHours, nowMs);
      } catch {
        ids = await listActiveCampaignIds(env, max);
      }
    } else {
      ids = await listActiveCampaignIds(env, max);
    }
  } catch {
    return result;
  }
  result.attempted = ids.length;
  for (const campaignId of ids) {
    try {
      const outcome = await prewarmCampaignLiveConfig(env, campaignId);
      if (outcome === "written") result.warmed += 1;
      else if (outcome === "failed") result.failed += 1;
      else result.skipped += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}
