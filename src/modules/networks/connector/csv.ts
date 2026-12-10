/**
 * connector/csv.ts —— 最小 CSV 解析（RFC4180 子集：引号包裹、转义双引号、CRLF）。
 *
 * 为什么不引依赖：Worker 包体预算（#719）与「零运行时依赖」既有约定；
 * 联盟侧导出 CSV 结构简单，本实现足够。
 */

/** 解析为二维数组。空行忽略。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    // 忽略纯空行
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      pushField();
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== "" || row.length) pushRow();
  return rows;
}

/** 二维数组 → 对象数组（可关闭表头）。列名 trim + 小写。 */
export function toObjects(rows: string[][], headerRow = true): Record<string, string>[] {
  if (!rows.length) return [];
  const header = headerRow ? rows[0] : rows[0].map((_, idx) => `c${idx}`);
  const keys = header.map((h) => h.trim().toLowerCase());
  const body = headerRow ? rows.slice(1) : rows;
  return body.map((cells) => {
    const obj: Record<string, string> = {};
    keys.forEach((k, idx) => {
      if (k) obj[k] = (cells[idx] ?? "").trim();
    });
    return obj;
  });
}

/** 取第一存在的非空列值（容忍联盟列名差异）。 */
export function pick(row: Record<string, string>, ...names: string[]): string {
  for (const n of names) {
    const v = row[n.toLowerCase()];
    if (v !== undefined && v !== "") return v;
  }
  return "";
}

/** 解析数字；统一剥离常见货币符号（$€£¥）、千分位逗号、空白与尾部货币码；非法/空 → undefined（不伪造 0）。 */
export function num(v: string): number | undefined {
  if (!v) return undefined;
  const cleaned = v
    .trim()
    .replace(/[$€£¥,\s]/g, "")
    .replace(/^[A-Za-z]{3}(?=[+-]?\d)/, "")
    .replace(/[A-Za-z]{3}$/, "");
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}
