// tls-lite.ts —— 简配 TLS 指纹 tls_lite_v1（docs/cloudflare-integration-plan-2026-11-22.md §3）。
// 只用 request.cf 可得、预期稳定的字段：tlsVersion、tlsClientCiphersSha1、httpProtocol、requestPriority 的结构。
// 不进指纹：tlsClientExtensionsSha1/Le（Chromium 每次连接打乱扩展顺序）、tlsClientHelloLength
// （padding/ECH/会话恢复会变）、tlsClientRandom（每次随机）。
// v1 字段集是假设；稳定性实测不达标的字段改出 v2，前缀 t1_/t2_ 区分，旧值不重算。
// 转发请求（Click API 断言的访客 IP）的 TLS 属于转发方服务器，调用方不得为其计算。

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export interface TlsLiteInput {
  tlsVersion?: unknown;
  tlsClientCiphersSha1?: unknown;
  httpProtocol?: unknown;
  requestPriority?: unknown;
}

/** 只保留键名序列（如 weight;exclusive;group;group-weight），丢弃随请求类型变化的数值。 */
export function priorityShape(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  return value
    .split(";")
    .map((part) => part.split("=")[0]?.trim().toLowerCase() ?? "")
    .filter(Boolean)
    .join(";");
}

/** 40 位 → 8 个 base32 字符。 */
function base32First40Bits(bytes: Uint8Array): string {
  let bits = 0n;
  for (let i = 0; i < 5; i += 1) bits = (bits << 8n) | BigInt(bytes[i] ?? 0);
  let out = "";
  for (let i = 7; i >= 0; i -= 1) out += BASE32[Number((bits >> BigInt(i * 5)) & 31n)];
  return out;
}

/** 缺少 TLS 版本或密码套件哈希时返回 null（未观察到，不伪造）。 */
export async function tlsLiteV1(input: TlsLiteInput): Promise<string | null> {
  const version = typeof input.tlsVersion === "string" ? input.tlsVersion : "";
  const ciphers = typeof input.tlsClientCiphersSha1 === "string" ? input.tlsClientCiphersSha1 : "";
  if (!version || !ciphers) return null;
  const protocol = typeof input.httpProtocol === "string" ? input.httpProtocol : "";
  const material = ["t1", version, ciphers, protocol, priorityShape(input.requestPriority)].join("|");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material)));
  return "t1_" + base32First40Bits(digest);
}
