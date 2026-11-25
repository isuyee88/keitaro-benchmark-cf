// crockford-base32.ts —— 26 位 Crockford Base32 出站 subid 编解码。
//
// 背景：出站 subid 从 526 字符的 ct3 payload 改为固定 26 字符的点击引用。
//   - 16 字节 UUID（128 位）左侧补 2 个 0 位凑成 130 位，再按 5 位一组输出 26 个字符；
//   - 字母表去掉 I/L/O/U（`0123456789ABCDEFGHJKMNPQRSTVWXYZ`），解码时 O→0、I/L→1，大小写不敏感；
//   - 首字符索引必须 ≤ 7（即补出的 2 个高位为 0），否则高位溢出直接判非法，避免解码出非 16 字节的值。

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ENCODED = /^[0-9A-HJKMNP-TV-Z]+$/;
const SUBID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalize(value: string): string {
  return value.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** 任意字节串 → Crockford Base32（每组 5 位，左侧零填充）；16 字节 UUID 得到 26 字符。 */
export function encodeCrockfordBase32(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  const chars = Math.ceil((bytes.length * 8) / 5);
  let out = "";
  for (let i = chars - 1; i >= 0; i -= 1) out += ALPHABET[Number((value >> BigInt(i * 5)) & 31n)];
  return out;
}

/** Crockford Base32 → 字节串；非法字符、空串以外的高位溢出返回 null。 */
export function decodeCrockfordBase32(value: string): Uint8Array | null {
  const normalized = normalize(value);
  if (normalized.length === 0 || !ENCODED.test(normalized)) return null;
  let decoded = 0n;
  for (const ch of normalized) decoded = (decoded << 5n) | BigInt(ALPHABET.indexOf(ch));
  const byteLength = Math.floor((normalized.length * 5) / 8);
  // 5 位一组的位数通常多于字节位数（截断余数位），高位必须为 0，否则无法无损还原。
  if (byteLength === 0 || decoded >> BigInt(byteLength * 8) !== 0n) return null;
  const out = new Uint8Array(byteLength);
  for (let i = byteLength - 1; i >= 0; i -= 1) {
    out[i] = Number(decoded & 0xffn);
    decoded >>= 8n;
  }
  return out;
}

/** UUID（带连字符，大小写不敏感）→ 26 位出站 subid；非 UUID 直接抛错，不静默编码。 */
export function encodeUuidToOutboundSubId(clickId: string): string {
  if (!UUID.test(clickId)) throw new Error("invalid click id: expected UUID");
  const hex = clickId.replace(/-/g, "").toLowerCase();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return encodeCrockfordBase32(bytes);
}

/** 26 位出站 subid → 小写带连字符 UUID；长度/字符/首字符越界一律返回 null。 */
export function decodeOutboundSubIdToUuid(value: string): string | null {
  const normalized = normalize(value);
  if (!SUBID.test(normalized)) return null;
  const bytes = decodeCrockfordBase32(normalized);
  if (!bytes || bytes.length !== 16) return null;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
