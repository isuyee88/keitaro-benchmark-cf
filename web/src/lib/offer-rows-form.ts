// offer-rows-form.ts —— Offer Settings / Values 的共享结构化行编辑纯逻辑。
// 两者的存储与消费者契约一致（见 src/lib/offer-landing-metadata.ts 与 src/lib/entities.ts 的 jsonRows）：
// JSON 字符串 = [{name, value}] 数组，≤50 行，name 非空且 ≤100，value ≤2048，重复 name 拒绝保存。
// 读回兼容两种历史形态：[{name,value}] 数组与 {name:value} 对象；行内未知键（extras）原样保留。

export interface OfferRowEntry {
  name: string;
  value: string;
  /** 行内 name/value 之外的未知键，保存时原样回写（未知字段兜底）。 */
  extras?: Record<string, unknown>;
}

export interface OfferRowIssue {
  /** 1-based 行号，供 UI 定位到具体行。 */
  row: number;
  message: string;
}

export type OfferRowsResult = { ok: true; rows: OfferRowEntry[] } | { ok: false; raw: string };

export const OFFER_ROWS_MAX = 50;
export const OFFER_ROW_NAME_MAX = 100;
export const OFFER_ROW_VALUE_MAX = 2048;

function objectToRow(entry: Record<string, unknown>): OfferRowEntry {
  const { name, value, ...extras } = entry;
  const row: OfferRowEntry = {
    name: name == null ? "" : String(name),
    value: value == null ? "" : String(value),
  };
  if (Object.keys(extras).length > 0) row.extras = extras;
  return row;
}

/** 兼容数组与对象两种历史形态；无法还原为 {name,value} 行时返回 repair 态（原样保留，不静默清空）。 */
export function parseOfferRows(raw: string): OfferRowsResult {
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
    return { ok: true, rows: parsed.map((entry) => objectToRow(entry as Record<string, unknown>)) };
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    // 历史 {name: value} 映射形态；值统一字符串化以匹配消费者字符串契约。
    return {
      ok: true,
      rows: Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({
        name,
        value: value == null ? "" : String(value),
      })),
    };
  }
  return { ok: false, raw };
}

/** 空名行不落库；名称 trim；空值保留；未知键回写。 */
export function serializeOfferRows(rows: OfferRowEntry[]): string {
  const clean = rows.filter((row) => row.name.trim() !== "");
  if (clean.length === 0) return "";
  return JSON.stringify(
    clean.map(({ name, value, extras }) => {
      const base: { name: string; value: string } = { name: name.trim(), value };
      if (extras && Object.keys(extras).length > 0) return { ...base, ...extras };
      return base;
    }),
  );
}

/** 行级校验：重复名定位到后出现的行；超长 name/value 定位到对应行；行数上限在 51 行指出。 */
export function offerRowIssues(rows: OfferRowEntry[]): OfferRowIssue[] {
  const issues: OfferRowIssue[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const name = rows[i].name.trim();
    if (!name) continue; // 空行不落库，不参与查重/长度校验
    const first = seen.get(name);
    if (first !== undefined) {
      issues.push({ row: i + 1, message: `Duplicate name "${name}" (first seen at row ${first + 1})` });
    } else {
      seen.set(name, i);
    }
    if (name.length > OFFER_ROW_NAME_MAX)
      issues.push({ row: i + 1, message: `Name exceeds ${OFFER_ROW_NAME_MAX} characters.` });
    if (rows[i].value.length > OFFER_ROW_VALUE_MAX)
      issues.push({ row: i + 1, message: `Value exceeds ${OFFER_ROW_VALUE_MAX} characters.` });
  }
  if (rows.length > OFFER_ROWS_MAX)
    issues.push({ row: OFFER_ROWS_MAX + 1, message: `No more than ${OFFER_ROWS_MAX} rows can be saved.` });
  return issues;
}
