// offer-config.ts —— 点击热路径 KV 配置的写穿/失效（PERF1 缓存一致性）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 只是 L3 读缓存。offer CRUD 成功后同步 KV：
// - 更新/创建：合并已有 alias/campaignId，只覆盖 offerId/url（点击只依赖 url）。
// - 删除：删 KV 键，避免继续 302 到已删除 offer。
// KV 故障不得回滚 D1 写；最长 1h TTL 后自然收敛到 D1 真源（无后台任务时需重新保存）。
import { CACHE_TTL } from "./cache";

export interface OfferConfig {
  offerId: string;
  url: string;
  alias?: string;
  campaignId?: string;
  status?: string; // active | paused | archived；旧缓存缺省视为 active
}

export function offerConfigKey(offerId: string): string {
  return `offer:${offerId}`;
}

export async function syncOfferConfig(
  kv: KVNamespace | undefined,
  row: Record<string, unknown>
): Promise<void> {
  if (!kv || typeof row.id !== "string" || typeof row.url !== "string") return;
  const key = offerConfigKey(row.id);
  const existing = (await kv.get(key, "json")) as Partial<OfferConfig> | null;
  const value: OfferConfig = {
    ...existing,
    offerId: row.id,
    url: row.url,
  };
  if (typeof row.status === "string") value.status = row.status;
  await kv.put(key, JSON.stringify(value), { expirationTtl: CACHE_TTL.offerConfigKv });
}

export async function removeOfferConfig(kv: KVNamespace | undefined, offerId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(offerConfigKey(offerId));
}
