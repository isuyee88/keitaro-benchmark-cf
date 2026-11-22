// click-ids.ts —— 可读点击 ID（sid）与 UUIDv7 点击 ID（docs/cloudflare-integration-plan-2026-11-22.md §5）。
//
// 参考 Keitaro 实测编码（subid = 访客段.访问次数.点击段；event id = UUIDv7）：稳定段在前、易变段在后。
//   sid      = <vkey:8>.<visitN>.<ts:9><rand:5>        例：k3j9x2ab.2.mfzq3c1x40c8z1
//   vkey     = HMAC(secret, "vk1|" + 访客依据) 的 40 位，base36 定长 8 位（第一方 cookie 优先，否则 ip+ua）
//   visitN   = 该访客第几次访问（十进制，1..999999）
//   clickId  = UUIDv7：48 位毫秒时间戳 | ver 7 | rand24 的高 12 位 | variant 10 | rand24 的低 12 位 | HMAC 派生 50 位
// clickId 完全由 (secret, vkey, ts, rand24) 决定，所以回传只拿到 sid 也能重算 clickId 并定位点击上下文分片；
// visitN 只用于展示，不参与派生。HMAC 位防止不知道密钥的人用 sid 拼出别人的 clickId。

const SID = /^([0-9a-z]{8})\.([1-9][0-9]{0,5})\.([0-9a-z]{9})([0-9a-z]{5})$/;
const MAX_TS = 36 ** 9; // 9 位 base36 可表示到约公元 5138 年
const RAND_LIMIT = 1 << 24;
const encoder = new TextEncoder();

export interface SidParts {
  vkey: string;
  visitN: number;
  ts: number;
  rand24: number;
}

async function hmac(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

function bitsOf(bytes: Uint8Array, count: number): bigint {
  let value = 0n;
  for (let i = 0; i < Math.ceil(count / 8); i += 1) value = (value << 8n) | BigInt(bytes[i] ?? 0);
  return value >> BigInt(Math.ceil(count / 8) * 8 - count);
}

/** 访客键：同一访客依据在同一密钥下恒定。 */
export async function visitorKey(secret: string, basis: string): Promise<string> {
  const value = bitsOf(await hmac(secret, "vk1|" + basis), 40);
  return value.toString(36).padStart(8, "0");
}

export function formatSid(parts: SidParts): string {
  if (!/^[0-9a-z]{8}$/.test(parts.vkey)) throw new Error("invalid vkey");
  if (!Number.isInteger(parts.visitN) || parts.visitN < 1 || parts.visitN > 999_999) throw new Error("invalid visitN");
  if (!Number.isInteger(parts.ts) || parts.ts < 0 || parts.ts >= MAX_TS) throw new Error("invalid ts");
  if (!Number.isInteger(parts.rand24) || parts.rand24 < 0 || parts.rand24 >= RAND_LIMIT)
    throw new Error("invalid rand");
  return `${parts.vkey}.${parts.visitN}.${parts.ts.toString(36).padStart(9, "0")}${parts.rand24.toString(36).padStart(5, "0")}`;
}

export function parseSid(sid: string): SidParts | null {
  const match = SID.exec(sid);
  if (!match) return null;
  const ts = parseInt(match[3]!, 36);
  const rand24 = parseInt(match[4]!, 36);
  if (rand24 >= RAND_LIMIT) return null;
  return { vkey: match[1]!, visitN: Number(match[2]), ts, rand24 };
}

/** 由 sid 的稳定部分派生 UUIDv7 点击 ID。 */
export async function deriveClickId(secret: string, parts: Omit<SidParts, "visitN">): Promise<string> {
  const mac50 = bitsOf(await hmac(secret, `sid1|${parts.vkey}|${parts.ts}|${parts.rand24}`), 50);
  const randA = BigInt(parts.rand24 >>> 12);
  const randB = (BigInt(parts.rand24 & 0xfff) << 50n) | mac50; // 62 位
  const value =
    (BigInt(parts.ts) << 80n) | (0x7n << 76n) | (randA << 64n) | (0b10n << 62n) | (randB & ((1n << 62n) - 1n));
  const hex = value.toString(16).padStart(32, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 生成一次点击的 sid 与 clickId。random 可注入以便测试。 */
export async function newClickIds(
  secret: string,
  input: { basis: string; visitN: number; now?: number; random?: () => number },
): Promise<{ sid: string; clickId: string; vkey: string; ts: number }> {
  const vkey = await visitorKey(secret, input.basis);
  const ts = input.now ?? Date.now();
  const rand24 = input.random
    ? Math.floor(input.random() * RAND_LIMIT) % RAND_LIMIT
    : crypto.getRandomValues(new Uint32Array(1))[0]! & (RAND_LIMIT - 1);
  const visitN = Math.min(Math.max(1, Math.trunc(input.visitN)), 999_999);
  return {
    sid: formatSid({ vkey, visitN, ts, rand24 }),
    clickId: await deriveClickId(secret, { vkey, ts, rand24 }),
    vkey,
    ts,
  };
}

/** 回传用：sid → 候选 clickId（当前密钥优先，其次上一把密钥，用于轮换期）。非法 sid 返回空数组。 */
export async function resolveSidClickIds(sid: string, secrets: readonly (string | undefined)[]): Promise<string[]> {
  const parts = parseSid(sid);
  if (!parts) return [];
  const out: string[] = [];
  for (const secret of secrets) if (secret) out.push(await deriveClickId(secret, parts));
  return [...new Set(out)];
}

/** UUIDv7 的毫秒时间戳（非 v7 返回 null）。 */
export function uuidV7Timestamp(id: string): number | null {
  const hex = id.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex) || hex[12] !== "7") return null;
  return parseInt(hex.slice(0, 12), 16);
}
