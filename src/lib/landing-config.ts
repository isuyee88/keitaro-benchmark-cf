// landing-config.ts —— 落地页 HTML 的 KV 写穿（F3 LP 路由）。
// 只有非空 html 才写键；点击热路径命中后直接返回 200 HTML，miss 则回退 offer 302。
import { CACHE_TTL } from "./cache";

export function landingConfigKey(landingId: string): string {
  return `landing:${landingId}`;
}

export async function syncLandingConfig(
  kv: KVNamespace | undefined,
  row: Record<string, unknown>
): Promise<void> {
  if (!kv || typeof row.id !== "string") return;
  const key = landingConfigKey(row.id);
  const html = typeof row.html === "string" ? row.html : "";
  if (!html.trim()) {
    await kv.delete(key);
    return;
  }
  await kv.put(key, html, { expirationTtl: CACHE_TTL.landingKv });
}

export async function removeLandingConfig(kv: KVNamespace | undefined, landingId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(landingConfigKey(landingId));
}
