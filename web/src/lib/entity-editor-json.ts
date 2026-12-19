// entity-editor-json.ts —— #1540/F-FORM-03：实体编辑器历史 JSON 的读写往返契约。
//
// 背景（AGENTS.md §7.1）：写入端接受的历史形态，读取端必须能解析；无法解析的非空存量必须
// **保留原文**并进入 repair 态，绝不静默回退为空数组/空值后被下一次编辑覆盖。纯函数集中在此，
// 组件只负责 repair UI（与 CountryJsonField / OfferRowsRepair / FlowFiltersEditor 同一模式）。
import { landingRoutingRulesSchema, type LandingRoutingRule } from "../../../shared/landing-routing";

export interface RowEntry {
  name: string;
  value: string;
}

export type RowsParseResult = { ok: true; rows: RowEntry[] } | { ok: false; raw: string };

/** 兼容三种存量形态：null/空串、[{name,value}]、{name: value} 对象。其余形态返回 repair。 */
export function parseRowEntries(raw: string): RowsParseResult {
  if (!raw.trim()) return { ok: true, rows: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, raw };
  }
  if (Array.isArray(parsed)) {
    if (!parsed.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry)))
      return { ok: false, raw };
    return {
      ok: true,
      rows: (parsed as Array<Record<string, unknown>>).map((entry) => ({
        name: String(entry.name ?? ""),
        value: String(entry.value ?? ""),
      })),
    };
  }
  if (parsed && typeof parsed === "object") {
    return {
      ok: true,
      rows: Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({
        name,
        value: String(value ?? ""),
      })),
    };
  }
  return { ok: false, raw };
}

export interface S2sEntry {
  name: string;
  value: string;
  method: "GET" | "POST";
  statuses: string[];
  params: Array<{ name: string; value: string }>;
}

export type S2sParseResult = { ok: true; rows: S2sEntry[] } | { ok: false; raw: string };

/** S2S postbacks 存量形态只接受 [{name,value,method?,statuses?,params?}] 数组；其余返回 repair。 */
export function parseS2sEntries(raw: string): S2sParseResult {
  if (!raw.trim()) return { ok: true, rows: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, raw };
  }
  if (!Array.isArray(parsed)) return { ok: false, raw };
  if (!parsed.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry))) return { ok: false, raw };
  return {
    ok: true,
    rows: (parsed as Array<Record<string, unknown>>).map((entry) => ({
      name: String(entry.name ?? ""),
      value: String(entry.value ?? ""),
      method: entry.method === "POST" ? "POST" : "GET",
      statuses: Array.isArray(entry.statuses) ? entry.statuses.map(String) : [],
      params: Array.isArray(entry.params)
        ? entry.params
            .filter((param): param is Record<string, unknown> => Boolean(param) && typeof param === "object")
            .map((param) => ({ name: String(param.name ?? ""), value: String(param.value ?? "") }))
        : [],
    })),
  };
}

export interface BotUaPattern {
  pattern: string;
  enabled: boolean;
  comment: string;
}

export type BotUaParseResult = { ok: true; patterns: BotUaPattern[] } | { ok: false; raw: string };

/** Flow 级自定义 Bot UA 模式：空值表示无模式；非空必须是对象数组，否则返回 repair。 */
export function parseBotUaPatterns(value: string | null | undefined): BotUaParseResult {
  if (!value || !value.trim()) return { ok: true, patterns: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { ok: false, raw: value };
  }
  if (!Array.isArray(parsed)) return { ok: false, raw: value };
  if (!parsed.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry)))
    return { ok: false, raw: value };
  // 原样保留行内未知键：后续编辑/保存时 {...row} 会一并回写（与服务端宽松读一致）。
  return { ok: true, patterns: parsed as BotUaPattern[] };
}

export type LandingRoutingParseResult = { ok: true; rules: LandingRoutingRule[] } | { ok: false; raw: string };

/**
 * Landing routing_rules 与运行时共享同一 schema（shared/landing-routing.ts）。
 * 运行时仍用宽松的 parseLandingRoutingRules（坏值按无规则交付），编辑器这里必须区分
 * 「合法空数组」与「无法解析」，否则首次编辑会把原文覆盖成空规则。
 */
export function parseLandingRoutingResult(raw: string): LandingRoutingParseResult {
  if (!raw.trim()) return { ok: true, rules: [] };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, raw };
  }
  const parsed = landingRoutingRulesSchema.safeParse(value);
  return parsed.success ? { ok: true, rules: parsed.data } : { ok: false, raw };
}
