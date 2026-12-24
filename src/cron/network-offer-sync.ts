import type { Env } from "../types";
import { queryAll } from "../infra/db";
import { syncNetworkOffersFromAdapter } from "../lib/network-sync/sync-engine";
import { invalidateNetworkOfferSyncCaches } from "../lib/network-sync/post-sync-invalidate";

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
      await invalidateNetworkOfferSyncCaches(env, String(row.id), res.affectedOfferIds, { kvSyncMode: "network" });
    } else if (res.circuitOpened) {
      circuitOpened++;
    }
  }
  return { attempted, succeeded, circuitOpened };
}
