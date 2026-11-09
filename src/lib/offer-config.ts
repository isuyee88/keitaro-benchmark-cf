// offer-config.ts —— 点击热路径 KV 配置的写穿/失效（PERF1 缓存一致性）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 只是 L3 读缓存。offer CRUD 成功后同步 KV：
// - 更新/创建：保留已有 alias/campaignId，覆盖点击侧的 URL、状态与跳转方式。
// - 删除：删 KV 键，避免继续跳到已删除 offer。
// 点击侧只读 KV，不回源 D1。TTL 过期不会重建；旧快照/写穿失败需重新保存或受控重建。
import { CACHE_TTL } from "./cache";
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
  const value: OfferConfig = {
    ...existing,
    offerId: row.id,
    url: row.url,
    redirectType: normalizeRedirectType(row.redirect_type),
    ...(typeof row.status === "string" ? { status: row.status } : {}),
  };
  await kv.put(key, JSON.stringify(value), { expirationTtl: CACHE_TTL.offerConfigKv });
}

export async function removeOfferConfig(kv: KVNamespace | undefined, offerId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(offerConfigKey(offerId));
}
