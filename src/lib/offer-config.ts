// offer-config.ts —— 点击热路径 KV 配置的写穿/失效（PERF1 缓存一致性）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 保存持久运行时快照。offer CRUD 成功后同步 KV：
// - 更新/创建：保留已有 alias/campaignId，覆盖点击侧的 URL、状态与跳转方式。
// - 删除：删 KV 键，避免继续跳到已删除 offer。
// 点击侧只读 KV，不回源 D1。缺失快照由管理保存或有界 Cron 修复重建。
import { normalizeRedirectType, type OfferRedirectType } from "./click-response";
import { parseNetworkOfferParameters, type NetworkOfferParameter } from "./network-offer-parameters";
import { offerLandingMetadata, type OfferLandingMetadata } from "./offer-landing-metadata";

export interface OfferConfig extends OfferLandingMetadata {
  offerId: string;
  url: string;
  alias?: string;
  campaignId?: string;
  status?: string; // active | paused | archived；旧缓存缺省视为 active
  redirectType?: OfferRedirectType; // 旧缓存缺省 302；CRUD 保存时同步 D1 redirect_type
  networkOfferParameters?: NetworkOfferParameter[];
}

export function offerConfigKey(offerId: string): string {
  return `offer:${offerId}`;
}

export async function syncOfferConfig(
  kv: KVNamespace | undefined,
  row: Record<string, unknown>,
  db?: D1Database,
): Promise<void> {
  if (!kv || typeof row.id !== "string" || typeof row.url !== "string") return;
  const key = offerConfigKey(row.id);
  const existing = (await kv.get(key, "json")) as Partial<OfferConfig> | null;
  const source = db ? await readOfferPublicationRow(db, row.id) : row;
  if (!source || source.archived_at || source.status === "archived") {
    await kv.delete(key);
    return;
  }
  const value = buildOfferConfig(source, existing);
  if (value) await kv.put(key, JSON.stringify(value));
}

/** Shared projection for CRUD publication and bounded D1 reconciliation. */
export function buildOfferConfig(
  row: Record<string, unknown>,
  existing: Partial<OfferConfig> | null = null,
): OfferConfig | null {
  if (typeof row.id !== "string" || typeof row.url !== "string") return null;
  const networkOfferParameters = parseNetworkOfferParameters(row.network_offer_parameters);
  return {
    ...existing,
    ...offerLandingMetadata(row),
    offerId: row.id,
    url: row.url,
    redirectType: normalizeRedirectType(row.redirect_type),
    ...(typeof row.status === "string" ? { status: row.status } : {}),
    ...(networkOfferParameters.length || existing?.networkOfferParameters !== undefined
      ? { networkOfferParameters }
      : {}),
  };
}

/** Same relationship projection is used by CRUD and bounded repair; no per-click refill is needed. */
export async function readOfferPublicationRow(db: D1Database, id: string): Promise<Record<string, unknown> | null> {
  const row = await db
    .prepare(
      "SELECT o.*, n.offer_parameters AS network_offer_parameters FROM offers o LEFT JOIN networks n ON n.id=o.network_id AND n.status='active' AND n.archived_at IS NULL WHERE o.id=?",
    )
    .bind(id)
    .first<Record<string, unknown>>();
  return row ? { ...row, id: String(row.id) } : null;
}

/** Publish a bounded first page immediately; the existing Offer sweep reconciles the remaining rows. */
export async function syncNetworkOffers(kv: KVNamespace | undefined, db: D1Database, networkId: string): Promise<void> {
  if (!kv) return;
  const rows = await db
    .prepare("SELECT id FROM offers WHERE network_id=? AND archived_at IS NULL ORDER BY id LIMIT 10")
    .bind(networkId)
    .all<{ id: number | string }>();
  const results = await Promise.allSettled(
    rows.results.map(({ id }) => syncOfferConfig(kv, { id: String(id), url: "" }, db)),
  );
  if (results.some((result) => result.status === "rejected"))
    throw new Error("Related Offer snapshot publication deferred");
}

export async function removeOfferConfig(kv: KVNamespace | undefined, offerId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(offerConfigKey(offerId));
}
