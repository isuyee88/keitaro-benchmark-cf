/**
 * click-snapshot-ae.ts —— Analytics Engine 点击事件统一快照读取器。
 *
 * 合并原先分散在 `click-macro-context-ae.ts`（90 天）与 `conversion-dimensions-backfill.ts`（35 天）
 * 的重复 AE SQL 与 JSON 解析逻辑，统一使用 90 天归因回溯窗口，供出站宏上下文与转化维度回填共用。
 *
 * @module lib/click-snapshot-ae
 */
import type { Env } from "../types";
import { clickAeDataset, clickAeTable } from "./ae-dataset";
import { queryReport } from "./report";

/** 统一 AE 归因回溯窗口（天）：覆盖最大归因窗口（90 天），确保历史转化也能补齐维度与出站宏。 */
export const AE_ATTRIBUTION_LOOKBACK_DAYS = 90;

/** 安全解析 JSON 对象字符串；非对象或非法 JSON 一律返回空对象。 */
export function safeJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 按 clickId 批量从 AE 拉取点击快照行（b1=clickId; b6..b9=country/device/os/browser;
 * b14..b18=subId1..5; b19=requestContext; b20=context JSON）。
 */
export async function fetchClickSnapshotRowsFromAe(
  env: Env,
  clickIds: readonly (string | null | undefined)[],
  lookbackDays = AE_ATTRIBUTION_LOOKBACK_DAYS,
): Promise<Record<string, unknown>[]> {
  if (!env.ANALYTICS_SQL) return [];
  const ids = [...new Set(clickIds.filter((id): id is string => Boolean(id)))].slice(0, 100);
  if (!ids.length) return [];
  const since = new Date(Date.now() - lookbackDays * 24 * 3600_000).toISOString();
  const params: Record<string, string> = { since };
  const slots = ids.map((id, index) => {
    params[`id${index}`] = id;
    return `$id${index}`;
  });
  return queryReport<Record<string, unknown>>(env.ANALYTICS_SQL, {
    sql: `SELECT
            blob1 AS clickId,
            blob6 AS country,
            blob7 AS device,
            blob8 AS os,
            blob9 AS browser,
            blob14 AS subId1,
            blob15 AS subId2,
            blob16 AS subId3,
            blob17 AS subId4,
            blob18 AS subId5,
            blob19 AS reqCtx,
            blob20 AS ctx
          FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
          WHERE timestamp >= $since AND blob1 IN (${slots.join(", ")}) LIMIT 500`,
    params,
  });
}
