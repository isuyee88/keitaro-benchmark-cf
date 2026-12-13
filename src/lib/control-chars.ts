// src/lib/control-chars.ts —— 控制字符清洗单一真源（single source of truth）。
// 含 `\u0000-\u001f`（C0 控制符）与 `\u007f`（DEL）。各收口点直接复用本函数，
// 禁止到处手写等价的正则/循环；等价 boolean 判定的实现见 postback.ts `hasControlChar`。

export function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += value[i];
  }
  return out;
}
