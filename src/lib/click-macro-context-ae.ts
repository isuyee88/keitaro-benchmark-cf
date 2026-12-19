/**
 * click-macro-context-ae.ts —— 出站 postback 延迟宏的 **AE 点击事件兜底**（externalId / subIds）。
 *
 * 为什么需要（2026-12-18 生产取证）：
 * - ClickContext DO 采集在点击「状态分层」热路径（`canSkipUniquenessDo`）下被跳过，
 *   `conversion_click_context` 长期为空（最近 14 条 context job 全部 pending）；
 * - 出站 S2S 的 `{external_id}` / `{sub_id_N}` 只从 D1 `conversion_click_context` 解析，
 *   于是永远延后 → 8 次后终态失败，流量平台收不到带唯一流量 ID 的转化；
 * - 但 **AE 点击事件里一直有** 这些事实：b20 `ctx.externalId`（流量平台唯一 ID）、
 *   b14–b18 = subId1–5、b20 `ctx.subIds[5..9]` = subId6–10。
 *
 * 本模块只读 AE（Analytics Engine），不写任何数据；解析失败/无行一律返回 null，由调用方延后。
 *
 * @module lib/click-macro-context-ae
 */
import type { Env } from "../types";
import { clickAeDataset, clickAeTable } from "./ae-dataset";
import type { PostbackMacroContext } from "./postback-macros";
import { queryReport } from "./report";

/** AE 回溯窗口（天）：覆盖归因窗口上限（90 天），确保历史转化也能补回唯一 ID。 */
const AE_LOOKBACK_DAYS = 90;

function safeJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** 把一条 AE 点击行解析为出站宏上下文；无 externalId 且无任何 subId → null。 */
export function parseAeMacroContext(row: Record<string, unknown>): PostbackMacroContext | null {
  const ctx = safeJsonObject(row.ctx);
  const tail = Array.isArray(ctx.subIds) ? ctx.subIds : [];
  const subIds = [
    text(row.subId1),
    text(row.subId2),
    text(row.subId3),
    text(row.subId4),
    text(row.subId5),
    // b20 仅保留 subId6–10（前 5 位置 null，避免与 b14–b18 重复占用 JSON 字节）。
    text(tail[5]),
    text(tail[6]),
    text(tail[7]),
    text(tail[8]),
    text(tail[9]),
  ];
  const externalId = text(ctx.externalId);
  const out: PostbackMacroContext = {};
  if (externalId.length > 0) out.externalId = externalId;
  if (subIds.some((value) => value.length > 0)) out.subIds = subIds;
  return out.externalId || out.subIds ? out : null;
}

/** 按 clickId 批量从 AE 拉取出站宏上下文（b1=clickId；b14–b18=subId1–5；b20=context JSON）。 */
export async function fetchClickMacroContextsFromAe(
  env: Env,
  clickIds: readonly (string | null | undefined)[],
): Promise<Map<string, PostbackMacroContext>> {
  const out = new Map<string, PostbackMacroContext>();
  if (!env.ANALYTICS_SQL) return out;
  const ids = [...new Set(clickIds.filter((id): id is string => Boolean(id)))].slice(0, 100);
  if (!ids.length) return out;
  const since = new Date(Date.now() - AE_LOOKBACK_DAYS * 24 * 3600_000).toISOString();
  const params: Record<string, string> = { since };
  const slots = ids.map((id, index) => {
    params[`id${index}`] = id;
    return `$id${index}`;
  });
  const rows = await queryReport<Record<string, unknown>>(env.ANALYTICS_SQL, {
    sql: `SELECT
            blob1 AS clickId,
            blob14 AS subId1,
            blob15 AS subId2,
            blob16 AS subId3,
            blob17 AS subId4,
            blob18 AS subId5,
            blob20 AS ctx
          FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
          WHERE timestamp >= $since AND blob1 IN (${slots.join(", ")}) LIMIT 500`,
    params,
  });
  for (const row of rows) {
    const clickId = text(row.clickId);
    if (!clickId || out.has(clickId)) continue;
    const parsed = parseAeMacroContext(row);
    if (parsed) out.set(clickId, parsed);
  }
  return out;
}

/** 单 clickId 的兜底解析器（供 drainPostbackOutbox 注入）；任何异常都收敛为 null（调用方延后）。 */
export function createAeMacroContextResolver(env: Env): (clickId: string) => Promise<PostbackMacroContext | null> {
  return async (clickId: string) => {
    if (!clickId) return null;
    try {
      const map = await fetchClickMacroContextsFromAe(env, [clickId]);
      return map.get(clickId) ?? null;
    } catch {
      return null;
    }
  };
}
