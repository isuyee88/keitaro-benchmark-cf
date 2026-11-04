// campaign-config.ts —— Campaign 级点击配置的 KV 写穿（F2 默认 source）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 只是点击热路径的 L3 读缓存。
// 仅当 default_source_id 非空时写键：无默认源的 campaign 不占 KV（点击侧 miss 即视为空）。
import { CACHE_TTL } from "./cache";

export interface CampaignConfig {
  campaignId: string;
  defaultSourceId: string;
}

export function campaignConfigKey(campaignId: string): string {
  return `campaign:${campaignId}`;
}

export function normalizeSourceId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 128);
}

export async function syncCampaignConfig(
  kv: KVNamespace | undefined,
  row: Record<string, unknown>
): Promise<void> {
  if (!kv || typeof row.id !== "string") return;
  const key = campaignConfigKey(row.id);
  const defaultSourceId = normalizeSourceId(row.default_source_id);
  if (!defaultSourceId) {
    await kv.delete(key);
    return;
  }
  const value: CampaignConfig = { campaignId: row.id, defaultSourceId };
  await kv.put(key, JSON.stringify(value), { expirationTtl: CACHE_TTL.campaignConfigKv });
}

export async function removeCampaignConfig(kv: KVNamespace | undefined, campaignId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(campaignConfigKey(campaignId));
}
