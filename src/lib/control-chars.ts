// src/lib/control-chars.ts —— 控制字符清洗单一真源（single source of truth）。
// 含 `\u0000-\u001f`（C0 控制符）与 `\u007f`（DEL）。
// - stripControlChars：删除控制符（写盘/出站前清洗）。
// - hasControlChar：判定是否含控制符（入站校验 reject 用）。
// 各处收口点一律复用本模块，禁止散落等价正则/循环实现。

export function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += value[i];
  }
  return out;
}

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
