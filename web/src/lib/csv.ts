// csv.ts —— CSV 单元格转义（RFC 4180）+ 公式注入防护。
// Excel/Sheets 会把 = + - @ 开头的单元格当公式执行；导出用户可控字段时必须加前导单引号。
export function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
