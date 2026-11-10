// offer-config.ts —— 点击热路径 KV 配置的写穿/失效（PERF1 缓存一致性）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 保存持久运行时快照。offer CRUD 成功后同步 KV：
// - 更新/创建：保留已有 alias/campaignId，覆盖点击侧的 URL、状态与跳转方式。
// - 删除：删 KV 键，避免继续跳到已删除 offer。
// 点击侧只读 KV，不回源 D1。缺失快照由管理保存或有界 Cron 修复重建。
import { normalizeRedirectType, type OfferRedirectType } from "./click-response";

export interface OfferConfig {
  offerId: string;
  url: string;
  alias?: string;
  campaignId?: string;
  status?: string; // active | paused | archived；旧缓存缺省视为 active
  redirectType?: OfferRedirectType; // 旧缓存缺省 302；CRUD 保存时同步 D1 redirect_type
}

export function offerConfigKey(offerId: string): string {
  return `offer:${offerId}`;
}

export async function syncOfferConfig(kv: KVNamespace | undefined, row: Record<string, unknown>): Promise<void> {
  if (!kv || typeof row.id !== "string" || typeof row.url !== "string") return;
  const key = offerConfigKey(row.id);
  const existing = (await kv.get(key, "json")) as Partial<OfferConfig> | null;
  const value = buildOfferConfig(row, existing);
  if (value) await kv.put(key, JSON.stringify(value));
}

/** Shared projection for CRUD publication and bounded D1 reconciliation. */
export function buildOfferConfig(
  row: Record<string, unknown>,
  existing: Partial<OfferConfig> | null = null,
): OfferConfig | null {
  if (typeof row.id !== "string" || typeof row.url !== "string") return null;
  return {
    ...existing,
    offerId: row.id,
    url: row.url,
    redirectType: normalizeRedirectType(row.redirect_type),
    ...(typeof row.status === "string" ? { status: row.status } : {}),
  };
}

export async function removeOfferConfig(kv: KVNamespace | undefined, offerId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(offerConfigKey(offerId));
}
