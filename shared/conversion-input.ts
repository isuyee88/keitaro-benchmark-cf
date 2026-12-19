/**
 * @module shared/conversion-input
 * Shared conversion input parsers and validators for postbacks and bulk imports.
 */
// conversion-input.ts —— postback 与批量导入共用的转化字段校验。
// 口径与 api-plan §5.4 / F5 一致：金额为有限数（#346 起允许负值）、币种 ISO-4217 三字母、唯一标记布尔。
// 返回 null 表示非法，由调用方决定 400 或逐行报错，避免静默落 0。

/** 金额绝对值上限：|v| ≤ 1e12 时双精度浮点仍可精确到分（<2^53 ≈ 9e15），
 *  且留有窗口内 SUM 聚合的余量；超界视为溢出/精度风险拒绝。
 *  Keitaro 未公布金额上限，此为工程安全界（沿用既有「非法 → null」校验风格）。 */
export const MAX_ABS_MONEY = 1_000_000_000_000;

/**
 * 金额：number 或数字字符串；空值 → 0；NaN/Infinity/|v| > MAX_ABS_MONEY → null。
 * #346（Keitaro 口径，docs.keitaro.io postback.html Optional Parameters）：
 * revenue/payout「Positive and negative values are supported」——负值 = rejected 扣回对冲，
 * 入账后报表 SUM 自然扣减；cost 走同一校验路径，允许负值表达对账调整（运营上少见）。
 */
export function parseMoney(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= MAX_ABS_MONEY ? n : null;
}

/** #1188 F9：区分「字段未出现」与「显式值」的可选金额解析结果。
 *  - absent（undefined / null / 空串或纯空白串）→ `{ present: false, value: undefined }`：
 *    更新时保留旧值，首插走默认 0。纯空白 JSON 值（如 `" "`）不得被 `Number(" ") === 0` 误清零。
 *  - 显式值（含 0）→ `{ present: true, value }`：`parseMoney` 语义不变（非法 → null）。 */
export type ParsedOptionalMoney = { present: false; value: undefined } | { present: true; value: number | null };

/**
 * Parses an optional money field, distinguishing absent/blank from explicit values.
 * @param v - Raw input value.
 * @returns Presence-tagged parse result.
 */
export function parseMoneyOptional(v: unknown): ParsedOptionalMoney {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    return { present: false, value: undefined };
  }
  return { present: true, value: parseMoney(v) };
}

/** 币种：空值 → USD；trim + 大写；非三字母 → null。 */
export function normalizeCurrency(raw: unknown): string | null {
  const currency = raw == null || raw === "" ? "USD" : String(raw).trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

/** #1188 F9：区分「字段未出现」与「显式币种/非法币种」的可选币种解析结果。
 *  - absent（undefined/null）→ `{ present: false, value: undefined }`：更新时保留旧币种，首插走运行时默认。
 *  - 显式值 → `{ present: true, value }`：`normalizeCurrency` 语义不变（非法 → null）。 */
export type ParsedOptionalCurrency = { present: false; value: undefined } | { present: true; value: string | null };

/**
 * Normalizes an optional ISO-4217 currency field, preserving absence on updates.
 * @param raw - Raw currency value.
 * @returns Presence-tagged normalization result.
 */
export function normalizeCurrencyOptional(raw: unknown): ParsedOptionalCurrency {
  if (raw === undefined || raw === null) return { present: false, value: undefined };
  return { present: true, value: normalizeCurrency(raw) };
}

/** 唯一标记：布尔原样；CSV 常见 "true"/"false"/"1"/"0"/"yes"/"no"；空 → false；其余 → null。 */
export function normalizeUnique(raw: unknown): boolean | null {
  if (raw === undefined || raw === null || raw === "") return false;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw === 1 ? true : raw === 0 ? false : null;
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s === "") return false;
    if (["true", "1", "yes", "y"].includes(s)) return true;
    if (["false", "0", "no", "n"].includes(s)) return false;
  }
  return null;
}
