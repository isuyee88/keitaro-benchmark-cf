import type { Env } from "../types";
import { queryAll } from "../infra/db";
import { syncNetworkOffersFromAdapter } from "../lib/network-sync/sync-engine";
import { syncNetworkOffers } from "../lib/offer-config";
import { invalidateCompiledLandingsForOffer } from "../lib/landing-offer-inline";

export async function runDueNetworkOfferSyncs(
  env: Env,
): Promise<{ attempted: number; succeeded: number; circuitOpened: number }> {
  if (!env.DB) return { attempted: 0, succeeded: 0, circuitOpened: 0 };
  const rows = await queryAll<{ id: string | number }>(
    env.DB,
    "SELECT id FROM networks WHERE sync_enabled = 1 AND sync_adapter IN ('partnerboost', 'impact') AND archived_at IS NULL",
  );
  let attempted = 0;
  let succeeded = 0;
  let circuitOpened = 0;
  for (const row of rows) {
    attempted++;
    const res = await syncNetworkOffersFromAdapter(env, env.DB, String(row.id));
    if (res.ok) {
      succeeded++;
      await Promise.all([
        env.DOMAIN_CONFIG_CACHE
          ? syncNetworkOffers(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id)).catch(() => {})
          : Promise.resolve(),
        ...(env.LANDING_PAGE_CACHE && res.affectedOfferIds.length > 0
          ? res.affectedOfferIds.map((offerId) =>
              invalidateCompiledLandingsForOffer(env.LANDING_PAGE_CACHE, env.DB, offerId).catch(() => {}),
            )
          : []),
      ]);
    } else if (res.circuitOpened) {
      circuitOpened++;
    }
  }
  return { attempted, succeeded, circuitOpened };
}
