// network-postback-key.ts —— #666 A2：每 Network 独立回传密钥。
// 只存 SHA-256 摘要；明文仅在生成/轮换时返回一次。密钥为 256 位随机数，摘要后按唯一索引点查，
// 不存在可被逐字符探测的比较步骤；全局 POSTBACK_KEY 路径仍用 safeEqual。

import { queryOne } from "../infra/db";

export const NETWORK_POSTBACK_KEY_TAG = "npk_";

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

export async function generateNetworkPostbackKey(): Promise<GeneratedNetworkKey> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = NETWORK_POSTBACK_KEY_TAG + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return { key, hash: await sha256Hex(key), prefix: key.slice(0, NETWORK_POSTBACK_KEY_TAG.length + 8) };
}

export interface ResolvedNetworkKey {
  networkId: string;
  status: string;
}

/**
 * 按摘要解析密钥所属 Network。非 npk_ 前缀直接返回 null，不触发 D1 读（全局密钥路径零额外开销）。
 * 已归档 Network 的密钥视为无效。
 */
export async function resolveNetworkByPostbackKey(
  db: D1Database,
  presented: string,
): Promise<ResolvedNetworkKey | null> {
  if (!presented.startsWith(NETWORK_POSTBACK_KEY_TAG) || presented.length > 256) return null;
  const row = await queryOne<{ id: number | string; status: string }>(
    db,
    "SELECT id, status FROM networks WHERE postback_key_hash = ? AND archived_at IS NULL",
    [await sha256Hex(presented)],
  );
  return row ? { networkId: String(row.id), status: String(row.status) } : null;
}
