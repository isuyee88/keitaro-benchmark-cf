// network-postback-key.ts —— #666 A2：每 Network 独立回传密钥。
// 只存 SHA-256 摘要；明文仅在生成/轮换时返回一次。密钥为纯 [A-Za-z0-9] 10–24 位（用户 2026-12-06 可用性
// 要求：缩短、禁破折号/下划线等标点），摘要后按唯一索引点查，不存在可被逐字符探测的比较步骤；
// 全局 POSTBACK_KEY 路径仍用 safeEqual。
// 兼容：#666 遗留的 "npk_<64位hex>" 密钥仍可鉴权（resolve 同时接受 10–24 位字母数字与 npk_ 前缀）。

import { queryOne } from "../infra/db";

/** #666 遗留密钥前缀（仅用于向后兼容解析；新密钥不再带该前缀）。 */
export const NETWORK_POSTBACK_KEY_TAG = "npk_";

/** 新密钥长度约束（用户要求 10–24 位纯字母数字）。 */
export const NETWORK_POSTBACK_KEY_MIN = 10;
export const NETWORK_POSTBACK_KEY_MAX = 24;
/** 实际生成长度：20 位（≈20×log2(62)≈119 bit 熵，落在 10–24 区间内）。 */
export const NETWORK_POSTBACK_KEY_LENGTH = 20;
const KEY_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const KEY_ALPHABET_LEN = KEY_ALPHABET.length;

/** 是否形似「新式」纯字母数字 10–24 位密钥。 */
export function isPlainAlphanumericKey(value: string): boolean {
  return /^[A-Za-z0-9]{10,24}$/.test(value);
}

export type GlobalKeyMode = "allow" | "warn" | "deny";

/** 全局 POSTBACK_KEY 灰度开关：allow（现状）→ warn（放行并计数）→ deny（拒绝）。未知值按 allow。 */
export function globalKeyMode(value: string | undefined): GlobalKeyMode {
  const v = value?.trim().toLowerCase();
  return v === "warn" || v === "deny" ? v : "allow";
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface GeneratedNetworkKey {
  /** 明文，仅此一次返回给管理员。 */
  key: string;
  hash: string;
  /** 列表/详情展示用前缀（不可还原密钥）。 */
  prefix: string;
}

/** 生成 20 位纯字母数字密钥（无破折号/下划线/其它标点）。 */
export async function generateNetworkPostbackKey(): Promise<GeneratedNetworkKey> {
  const bytes = crypto.getRandomValues(new Uint8Array(NETWORK_POSTBACK_KEY_LENGTH));
  let key = "";
  for (let i = 0; i < NETWORK_POSTBACK_KEY_LENGTH; i++) key += KEY_ALPHABET[bytes[i] % KEY_ALPHABET_LEN];
  return { key, hash: await sha256Hex(key), prefix: key.slice(0, 8) };
}

export interface ResolvedNetworkKey {
  networkId: string;
  status: string;
}

/**
 * 按摘要解析密钥所属 Network。仅对「形似 10–24 位字母数字」或「#666 遗留 npk_ 前缀」做摘要点查；
 * 其它明文（如全局 POSTBACK_KEY）直接返回 null，不触发 D1 读（全局密钥路径零额外开销）。
 * 已归档 Network 的密钥视为无效。
 */
export async function resolveNetworkByPostbackKey(
  db: D1Database,
  presented: string,
): Promise<ResolvedNetworkKey | null> {
  const isLegacy = presented.startsWith(NETWORK_POSTBACK_KEY_TAG);
  if ((!isPlainAlphanumericKey(presented) && !isLegacy) || presented.length > 256) return null;
  const row = await queryOne<{ id: number | string; status: string }>(
    db,
    "SELECT id, status FROM networks WHERE postback_key_hash = ? AND archived_at IS NULL",
    [await sha256Hex(presented)],
  );
  return row ? { networkId: String(row.id), status: String(row.status) } : null;
}
