// landing-config.ts —— 落地页 HTML 的 KV 写穿（F3 LP 路由）。
// 只有非空 html 才写键；点击热路径命中后直接返回 200 HTML，miss 则回退 offer 302。

export function landingConfigKey(landingId: string): string {
  return `landing:${landingId}`;
}

export function buildLandingHtml(row: Record<string, unknown>): string | null {
  const html = typeof row.html === "string" ? row.html : "";
  return html.trim() ? html : null;
}

export async function syncLandingConfig(kv: KVNamespace | undefined, row: Record<string, unknown>): Promise<void> {
  if (!kv || typeof row.id !== "string") return;
  const key = landingConfigKey(row.id);
  const html = buildLandingHtml(row);
  if (html === null) {
    await kv.delete(key);
    return;
  }
  await kv.put(key, html);
}

export async function removeLandingConfig(kv: KVNamespace | undefined, landingId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(landingConfigKey(landingId));
}
