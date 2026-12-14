/**
 * progression-values.ts —— B06：progression 各只读面共享的 AE 响应值解析单一事实源。
 *
 * 供 progression-query / progression-report / progression-landing-metrics /
 * progression-rollup-query / progression-capture 复用；任何 AE envelope 的对象形状判定
 * 与非负安全整数值解析只允许从这里派生。缺失或畸形值统一返回 null（不解释为 0），
 * 由各面的「先验 COUNT 再归一 SQL-null SUM」规则自行决定归一策略。
 */

const AE_NUMBER_RE = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

/** AE 响应信封的普通对象判定（非 null、非数组）。 */
export function aeRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 解析 AE 返回的 numeric 值：数字原样可，数字字符串须匹配十进制/exponent 字面量；
 * 结果为有限非负安全整数（含 0），否则 null。SQL SUM 的空值语义由调用方处理。
 */
export function aeNumeric(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !AE_NUMBER_RE.test(value))) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER ? number : null;
}
