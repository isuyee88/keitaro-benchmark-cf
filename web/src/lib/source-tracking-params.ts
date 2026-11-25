// source-tracking-params.ts —— 把 Campaign 所选流量来源的 Parameters 行（{name: 跟踪参数, value: 平台宏}）
// 拼到跟踪链接后面，例如 sub_id_1={zoneid}&external_id={clickid}。平台宏的花括号原样保留，由流量平台替换。
import { isRemovedSubIdKey, INBOUND_PARAMETER_KEYS } from "../../../shared/inbound-parameters";
import { readInboundAliasText } from "./inbound-parameters-form";

const SAFE_NAME = /^[A-Za-z0-9_.~-]{1,64}$/;

export interface SourceParamRow {
  name: string;
  value: string;
}

/** 解析来源的 api_config JSON；非法、空名、不安全名、已移除的 sub_id_11..30、重复名一律丢弃。 */
export function sourceParamRows(raw: unknown): SourceParamRow[] {
  let rows: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return [];
    try {
      rows = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: SourceParamRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const name = String((row as { name?: unknown }).name ?? "").trim();
    const value = String((row as { value?: unknown }).value ?? "").trim();
    if (!name || !value || !SAFE_NAME.test(name) || isRemovedSubIdKey(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, value });
  }
  return out;
}

/** URL 编码值但保留宏花括号，使 {zoneid} / {{ad.id}} 字面量留给流量平台替换。 */
function encodeMacro(value: string): string {
  return encodeURIComponent(value).replace(/%7B/gi, "{").replace(/%7D/gi, "}");
}

/** 把来源参数追加到基础链接；基础链接已有的同名参数不覆盖，保留 #fragment。 */
export function appendSourceParams(baseUrl: string, rows: readonly SourceParamRow[]): string {
  if (!baseUrl || rows.length === 0) return baseUrl;
  const hash = baseUrl.indexOf("#");
  const main = hash < 0 ? baseUrl : baseUrl.slice(0, hash);
  const fragment = hash < 0 ? "" : baseUrl.slice(hash);
  let existing: Set<string>;
  try {
    existing = new Set(new URL(main).searchParams.keys());
  } catch {
    return baseUrl;
  }
  const query = rows
    .filter((row) => !existing.has(row.name))
    .map((row) => `${row.name}=${encodeMacro(row.value)}`)
    .join("&");
  if (!query) return baseUrl;
  return `${main}${main.includes("?") ? "&" : "?"}${query}${fragment}`;
}

export interface SourceParamMapping {
  name: string;
  field: string | null;
}

function fieldLabel(key: string): string {
  return key.startsWith("sub_id_") ? `Sub ID ${key.slice(7)}` : key;
}

/** 把来源参数名映射到 Campaign 入站别名指向的规范字段；未映射返回 null（仅展示，不改链接）。 */
export function sourceParamMapping(rows: readonly SourceParamRow[], aliases: unknown): SourceParamMapping[] {
  const text = typeof aliases === "string" ? aliases : JSON.stringify(aliases ?? {});
  const parsed = readInboundAliasText(text);
  const reverse = new Map<string, string>();
  if (parsed.ok) {
    for (const [key, names] of Object.entries(parsed.aliases)) {
      for (const name of names) if (!reverse.has(name)) reverse.set(name, key);
    }
  }
  return rows.map((row) => {
    const key = reverse.get(row.name) ?? (INBOUND_PARAMETER_KEYS.includes(row.name) ? row.name : undefined);
    return { name: row.name, field: key ? fieldLabel(key) : null };
  });
}
