/**
 * @module shared/s2s-status-mapping
 * Limits and result types for S2S outbound postback status mapping.
 */
// s2s-status-mapping.ts —— #348 S2S 出站 {status:mapping} 的状态字典（A1 差异表 #26）。
// Keitaro 口径（docs.keitaro.io/en/campaigns-and-streams/s2s-postback-placeholders.html
// 「Replacing Keitaro status to another one」）：出站回传可把跟踪器状态改写为对端字典值，
// 例 {status: lead=0 sale=1} 或 {status:mapping}。本仓映射来源 = Traffic Source 配置的
// JSON 行（s2s_status_mapping，如 {"sale":"converted","lead":"pending"}）；无映射/无键回落原状态。
// 安全：值字符集白名单 + 长度上限——映射值会进入出站 URL，杜绝注入面；
// 键限定 POSTBACK_STATUSES 枚举，与 #295 的 scope 校验同源。
import { POSTBACK_STATUSES } from "./postback-statuses";

/** Maximum number of status mapping entries allowed per S2S configuration. */
export const S2S_STATUS_MAPPING_MAX_ENTRIES = 50;
/** Maximum character length for mapped S2S status values. */
export const S2S_STATUS_MAPPING_MAX_VALUE_LENGTH = 64;
const MAPPING_VALUE_PATTERN = /^[A-Za-z0-9_.:-]+$/;

/** Map from internal conversion status to outbound S2S status token. */
export type S2SStatusMapping = Record<string, string>;
/** Validation result for S2S status mapping parser. */
export type S2SStatusMappingResult = { ok: true; mapping: S2SStatusMapping } | { ok: false };

/** 解析状态映射配置。接受 JSON 字符串（D1 文本列）或已解析对象（运行时复用）。
 * - 空/缺省 = 无映射（出站回落原状态，不阻断投递——映射是改写不是过滤，失败开路）。
 * - 结构非法 = {ok:false}（写入口拒绝保存；读入口回落原状态）。 */
export function parseS2SStatusMapping(raw: unknown): S2SStatusMappingResult {
  if (raw === undefined || raw === null || raw === "") return { ok: true, mapping: {} };
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    if (raw.length > 8192) return { ok: false };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > S2S_STATUS_MAPPING_MAX_ENTRIES) return { ok: false };
  const mapping: S2SStatusMapping = {};
  for (const [key, value] of entries) {
    // 键必须是小写状态枚举成员（大小写严格，避免存值歧义）
    if (!POSTBACK_STATUSES.includes(key as never)) return { ok: false };
    if (
      typeof value !== "string" ||
      !value ||
      value.length > S2S_STATUS_MAPPING_MAX_VALUE_LENGTH ||
      !MAPPING_VALUE_PATTERN.test(value)
    )
      return { ok: false };
    mapping[key] = value;
  }
  return { ok: true, mapping };
}
