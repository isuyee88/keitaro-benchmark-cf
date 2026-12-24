/**
 * @module lib/network-sync/post-sync-invalidate
 * Single Source of Truth (SSOT) post-sync cache invalidation shared by both
 * Network Offer Sync paths (`admin-networks-sync` / `cron/network-offer-sync`
 * and `modules/networks/connector/offer-sync`) (#1871).
 */
import type { Env } from "../../types";
import { invalidateCompiledLandingsForOffer } from "../landing-offer-inline";
import { invalidateConfigForEntity } from "../live-config-cache";
import { syncNetworkOffers, syncOfferConfig } from "../offer-config";

const MAX_INVALIDATED_OFFERS = 50;

export interface InvalidateNetworkOfferSyncOptions {
  /**
   * - `"network"`: refreshes the whole network's offers KV via `syncNetworkOffers`
   *   (used by PartnerBoost/Impact adapter sync).
   * - `"offers"`: refreshes each touched offer's KV via `syncOfferConfig`
   *   (used by generic CSV/JSON connector sync).
   */
  kvSyncMode?: "network" | "offers";
}

/**
 * Synchronizes Offer KV snapshots, invalidates live edge-config entries, and purges
 * compiled landing-page caches referencing any affected Offer IDs.
 */
export async function invalidateNetworkOfferSyncCaches(
  env: Env,
  networkId: string,
  affectedOfferIds: readonly string[],
  opts: InvalidateNetworkOfferSyncOptions = {},
): Promise<void> {
  const kvSyncMode = opts.kvSyncMode ?? "network";
  const uniqueIds = [...new Set(affectedOfferIds.filter((id) => typeof id === "string" && id.trim().length > 0))].slice(
    0,
    MAX_INVALIDATED_OFFERS,
  );

  const tasks: Array<Promise<unknown>> = [];

  if (kvSyncMode === "network" && env.DOMAIN_CONFIG_CACHE && env.DB) {
    tasks.push(syncNetworkOffers(env.DOMAIN_CONFIG_CACHE, env.DB, networkId).catch(() => {}));
  }

  for (const offerId of uniqueIds) {
    if (kvSyncMode === "offers" && env.DOMAIN_CONFIG_CACHE && env.DB) {
      tasks.push(syncOfferConfig(env.DOMAIN_CONFIG_CACHE, { id: offerId, url: "" }, env.DB).catch(() => {}));
    }
    tasks.push(invalidateConfigForEntity(env, "offers", offerId, "offer_sync").catch(() => {}));
    if (env.LANDING_PAGE_CACHE && env.DB) {
      tasks.push(invalidateCompiledLandingsForOffer(env.LANDING_PAGE_CACHE, env.DB, offerId).catch(() => {}));
    }
  }

  await Promise.all(tasks);
}
