/**
 * @module src/lib/network-sync/sync-preview
 * Read-only remote Offer discovery preview: fetches from the configured affiliate adapter,
 * applies universal media-buying filters (EPC / CR / Payout / GEO / Approval), and annotates
 * each candidate with whether it is already synced in D1.
 */
import type { Env } from "../../types";
import { filterAndSortExternalOffers, type OfferSyncFilters } from "../../../shared/offer-sync-filters";
import { edgeCache, readThroughEdgeJson } from "../../infra/cache";
import { queryAll, queryOne, type DbLike } from "../../infra/db";
import { decryptCredential } from "../credential-vault";
import { isAllowedOutboundPostbackDestination } from "../outbound-url";
import { fetchImpactOffers } from "./impact";
import { fetchPartnerBoostOffers } from "./partnerboost";
import type { ExternalOfferRecord, NetworkSyncAdapter, NetworkSyncPreviewResult } from "./types";

interface NetworkCredRow {
  id: string | number;
  sync_adapter?: string | null;
  api_url?: string | null;
  api_key_encrypted?: string | null;
}

function extractNumericBrandIds(query: string | undefined): string[] {
  if (!query) return [];
  const parts = query
    .split(/[\s,，;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0 || !parts.every((p) => /^\d{3,12}$/.test(p))) return [];
  return [...new Set(parts)].slice(0, 20);
}

async function fetchAdapterRecords(
  adapter: NetworkSyncAdapter,
  apiUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  filters?: Partial<OfferSyncFilters>,
): Promise<ExternalOfferRecord[]> {
  if (apiUrl && !isAllowedOutboundPostbackDestination(apiUrl)) {
    throw new Error("blocked outbound sync url");
  }
  const brandIds = extractNumericBrandIds(filters?.query);
  const startPage = Math.max(1, filters?.page ?? 1);
  if (adapter === "partnerboost") {
    return fetchPartnerBoostOffers({ apiUrl, apiKey, fetchImpl, maxPages: 2, startPage, brandIds });
  }
  if (adapter === "impact") return fetchImpactOffers({ apiUrl, apiKey, fetchImpl, maxPages: 5 });
  return [];
}

function previewError(networkId: string, adapter: NetworkSyncAdapter, error: string): NetworkSyncPreviewResult {
  return { ok: false, networkId, adapter, totalFetched: 0, matchedCount: 0, items: [], error };
}

const PREVIEW_CACHE_TTL_SEC = 120;

function buildPreviewCacheKey(
  env: Partial<Env>,
  networkId: string,
  adapter: NetworkSyncAdapter,
  filters?: Partial<OfferSyncFilters>,
): string {
  const envTag = env.ENVIRONMENT ?? "default";
  const brandIds = extractNumericBrandIds(filters?.query).sort().join(",");
  const page = Math.max(1, filters?.page ?? 1);
  return `net-sync-preview:v1:${envTag}:${networkId}:${adapter}:p${page}:b${brandIds}`;
}

async function loadExistingOfferMap(db: DbLike, networkId: string): Promise<Map<string, string>> {
  const rows = await queryAll<{ id: string | number; external_offer_id: string | null }>(
    db,
    "SELECT id, external_offer_id FROM offers WHERE CAST(network_id AS TEXT) = ? AND external_offer_id IS NOT NULL AND archived_at IS NULL",
    [networkId],
  );
  const map = new Map<string, string>();
  for (const r of rows) {
    if (r.external_offer_id) map.set(r.external_offer_id, String(r.id));
  }
  return map;
}

/**
 * Previews remote affiliate offers filtered by universal EPC/CR/Payout/Country criteria without writing to D1.
 */
export async function previewNetworkOffersFromAdapter(
  env: Partial<Env>,
  db: DbLike,
  networkId: string,
  opts: { filters?: Partial<OfferSyncFilters>; fetchImpl?: typeof fetch } = {},
): Promise<NetworkSyncPreviewResult> {
  const network = await queryOne<NetworkCredRow>(
    db,
    "SELECT id, sync_adapter, api_url, api_key_encrypted FROM networks WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL",
    [networkId],
  );
  if (!network) return previewError(networkId, "none", "Network not found");

  const adapter = (network.sync_adapter ?? "none") as NetworkSyncAdapter;
  if (adapter === "none" || !network.api_url || !network.api_key_encrypted) {
    return previewError(networkId, adapter, "请先在上方保存同步适配器、API URL 与 API Key 后再预览选品。");
  }

  const cred = await decryptCredential(env, network.api_key_encrypted).catch(() => null);
  const apiKey = cred?.apiToken?.trim() ?? "";
  if (!apiKey) return previewError(networkId, adapter, "无法解密已存 API Key，请重新输入并保存。");

  let fetched: ExternalOfferRecord[];
  try {
    const cacheKey = buildPreviewCacheKey(env, networkId, adapter, opts.filters);
    const cache = opts.fetchImpl ? undefined : edgeCache();
    fetched = await readThroughEdgeJson(cache, cacheKey, PREVIEW_CACHE_TTL_SEC, () =>
      fetchAdapterRecords(adapter, network.api_url!, apiKey, opts.fetchImpl ?? fetch, opts.filters),
    );
  } catch (err) {
    return previewError(networkId, adapter, err instanceof Error ? err.message : "远端联盟 API 请求失败");
  }

  const existingMap = await loadExistingOfferMap(db, networkId);
  const filtered = filterAndSortExternalOffers(fetched, opts.filters);
  const hasEpcOrCrMetrics = fetched.some((r) => r.epc != null || r.conversionRate != null);
  const hasFixedPayout = fetched.some((r) => r.payout > 0);
  const items = filtered.slice(0, 200).map((rec) => {
    const localId = existingMap.get(rec.externalOfferId) ?? null;
    return { ...rec, alreadySynced: localId !== null, localOfferId: localId };
  });

  return {
    ok: true,
    networkId,
    adapter,
    totalFetched: fetched.length,
    matchedCount: filtered.length,
    hasEpcOrCrMetrics,
    hasFixedPayout,
    items,
  };
}
