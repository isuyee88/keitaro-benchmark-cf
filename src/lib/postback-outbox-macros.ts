// postback-outbox-macros.ts —— 投递前宏解析（延迟宏 + 未知宏守卫），与领取/发送解耦。
//
// 背景（2026-12-18 生产取证）：ClickContext DO 采集在「状态分层」热路径（canSkipUniquenessDo）
// 下被跳过，conversion_click_context 长期为空，导致 {external_id}/{sub_id_N} 永远解析不出，
// 流量平台收不到带唯一 ID 的转化。本模块因此提供两级来源：
//   1) D1 conversion_click_context（DO 采集链路可用时）；
//   2) 调用方注入的兜底解析器（生产接线 = AE 点击事件，见 click-macro-context-ae.ts）。
// 另加未知宏守卫：模板里既不在基础集也不在延迟集的宏（如 {t10} / {REPLACE}）**绝不字面量外发**
// —— 2026-12-08~12-17 共 69 条转化把 token={t10} 原样发给了 conversionpx（HTTP 200 但平台无法归因）。
import type { D1Database } from "@cloudflare/workers-types";
import { queryOne } from "../infra/db";
import {
  findUnknownPostbackMacros,
  hasDeferredPostbackMacro,
  resolvePostbackDeferredMacros,
  type PostbackMacroContext,
} from "./postback-outbound";
import type { OutboxRow } from "./postback-outbox";

/** 兜底宏上下文解析器（按 clickId 返回 AE 点击事件里的 externalId / subIds）。 */
export type MacroContextFallback = (clickId: string) => Promise<PostbackMacroContext | null>;

export type MacroDeferReason =
  "conversion_context_unavailable" | "postback_macro_unresolved" | "postback_unknown_macro";

export type MacroResolution = { kind: "send"; sendUrl: string } | { kind: "defer"; reason: MacroDeferReason };

interface MacroRow {
  clickId: string | null;
  clientJson: string | null;
  subIdsJson: string | null;
}

function safeJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function safeSubIds(value: string | null | undefined): string[] | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 10 && parsed.every((v) => typeof v === "string")
      ? (parsed as string[])
      : null;
  } catch {
    return null;
  }
}

/** 投递时从 conversion_click_context 读取点击上下文（externalId 在 client_json，subIds 在 sub_ids_json）。 */
async function loadMacroRow(db: D1Database, conversionId: string): Promise<MacroRow | null> {
  const row = await queryOne<MacroRow>(
    db,
    "SELECT c.click_id AS clickId, x.client_json AS clientJson, x.sub_ids_json AS subIdsJson" +
      " FROM conversions c" +
      " LEFT JOIN conversion_click_context x ON x.campaign_id = c.campaign_id AND x.click_id = c.click_id" +
      " WHERE c.conversion_id = ?",
    [conversionId],
  );
  return row ?? null;
}

function contextFromRow(row: MacroRow): PostbackMacroContext | null {
  if (row.clientJson == null && row.subIdsJson == null) return null;
  const client = safeJsonObject(row.clientJson);
  const subIds = safeSubIds(row.subIdsJson);
  const ctx: PostbackMacroContext = {};
  if (typeof client.externalId === "string" && client.externalId.length > 0) ctx.externalId = client.externalId;
  if (subIds && subIds.some((v) => v.length > 0)) ctx.subIds = subIds;
  return ctx.externalId || ctx.subIds ? ctx : null;
}

/** 未知宏守卫：剩余宏既非基础宏也非延迟宏 → 延后（绝不把字面量宏发往对端）。 */
function finalizeSendUrl(url: string): MacroResolution {
  const unknown = findUnknownPostbackMacros(url);
  if (unknown.length > 0) {
    console.warn({ event: "postback_unknown_macro", macros: unknown, url });
    return { kind: "defer", reason: "postback_unknown_macro" };
  }
  return { kind: "send", sendUrl: url };
}

/** 解析出站 URL 的延迟宏；上下文缺失/未解析/存在未知宏 → 延后重试，绝不外发字面量宏。 */
export async function resolveMacroTarget(
  db: D1Database,
  row: OutboxRow,
  fallback?: MacroContextFallback,
): Promise<MacroResolution> {
  const macroRow = await loadMacroRow(db, row.conversion_id);
  let ctx = macroRow ? contextFromRow(macroRow) : null;
  if (ctx === null && fallback && macroRow?.clickId) {
    ctx = await fallback(macroRow.clickId).catch(() => null);
  }
  if (!hasDeferredPostbackMacro(row.url)) return finalizeSendUrl(row.url);
  if (ctx === null) return { kind: "defer", reason: "conversion_context_unavailable" };
  const resolved = resolvePostbackDeferredMacros(row.url, ctx);
  if (resolved.unresolved.length > 0) return { kind: "defer", reason: "postback_macro_unresolved" };
  return finalizeSendUrl(resolved.url);
}
