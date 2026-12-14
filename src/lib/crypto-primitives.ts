// crypto-primitives.ts —— 安全原语单一事实源（2026-12-14 backend-single-source-remediation B04）。
// 全仓唯一的 sha256 / 计算时序比较 / base64url 实现；调用方保留自己的规范化与错误包装
// （如 CAPI trim/lowercase、JWT 抛错、Cookie null），禁止在此实现业务规则或自行 trim/lowercase。
//
// 语义契约：
// - sha256* 接受任意字节；输出小写 hex / raw bytes。
// - constantTimeEqualBytes 等长时逐字节累异或（长度不等直接 false，不外泄字节内容）。
// - base64UrlEncode 输出无填充 base64url（- _）；dec decode 失败抛错；try 版返回 null，
//   调用方不得把 null 静默转成空字节。

/** 字节 → 小写 hex（无分隔）。 */
function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export async function sha256Bytes(bytes: BufferSource): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function sha256HexBytes(bytes: BufferSource): Promise<string> {
  return toHex(await sha256Bytes(bytes));
}

export async function sha256HexText(value: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(value));
}

/**
 * 恒定时间字节比较（防时序侧信道；禁止对签名/密码摘要用 `===`）。
 * 长度不等 → false（只泄露长度，调用方已知该长度）；等长时全算完再给结果。
 */
export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let acc = 0;
  for (let i = 0; i < a.length; i++) acc |= a[i] ^ b[i];
  return acc === 0;
}

function base64UrlPadded(value: string): string {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  return b64 + "=".repeat((4 - (b64.length % 4)) % 4);
}

/** 字节 → 无填充 base64url（- _；无 =）。 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64url → 字节；非法字符/编码 → 抛错（调用方自行决定包装为 null / 500）。 */
export function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("Invalid base64url");
  const bin = atob(base64UrlPadded(value));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** try 版 decode；非法 → null（调用方不得静默转成空字节）。 */
export function tryBase64UrlDecode(value: string): Uint8Array | null {
  try {
    return base64UrlDecode(value);
  } catch {
    return null;
  }
}
