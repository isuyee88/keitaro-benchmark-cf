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

/** 币种：空值 → USD；trim + 大写；非三字母 → null。 */
export function normalizeCurrency(raw: unknown): string | null {
  const currency = raw == null || raw === "" ? "USD" : String(raw).trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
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
