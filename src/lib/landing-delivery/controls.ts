/**
 * Pre-delivery side-effect controls and tiered-cached current-flow authority lookups.
 *
 * @module lib/landing-delivery/controls
 */

import { executeBatch, prepareStmt, queryOne } from "../../infra/db";
import type { Env } from "../../types";
import { contentKvCacheTtlSeconds } from "../env-tuning";
import { visibleFlowIdsSql as visibleFlowIds } from "../flow-visibility";
import { liveConfigCacheTtlSeconds, readCampaignEpoch, readLiveConfigVersion } from "../live-config-cache";
import type { FlowDeliveryVersion } from "../runtime-delivery-versions";
import { TieredCache } from "../tiered-cache";
import { defaultPrivacy, defaultTrackingCookies, primary, settingAllowed, storage } from "./helpers";
import type { CurrentFlow, DeliverySideEffectControls } from "./types";

const SIDE_EFFECT_CONTROLS_REASON = "authorization-unavailable";

function partialSideEffectControls(): { status: "partial"; reason: string } {
  console.warn({ event: "delivery_side_effect_controls_partial", reason: SIDE_EFFECT_CONTROLS_REASON });
  return { status: "partial", reason: SIDE_EFFECT_CONTROLS_REASON };
}

/** Authorizes pre-delivery DO side effects from primary D1 state without changing Flow filter/rotation semantics. */
export async function loadDeliverySideEffectControls(
  database: D1Database,
  campaignId: string,
): Promise<DeliverySideEffectControls> {
  type ControlRow = {
    privacy_key: string | null;
    privacy_value: unknown;
    main_key: string | null;
    main_value: unknown;
    flow_id?: string | number;
  };
  const db = primary(database);
  let reads: ReadonlyArray<{
    success: boolean;
    results?: ReadonlyArray<ControlRow>;
  }>;
  try {
    reads = await executeBatch<ControlRow>(db, [
      prepareStmt(
        db,
        `SELECT p.key AS privacy_key,p.value AS privacy_value,m.key AS main_key,m.value AS main_value
        FROM (SELECT 1) scope LEFT JOIN app_settings p ON p.key='privacy'
        LEFT JOIN app_settings m ON m.key='main'`,
      ),
      prepareStmt(
        db,
        `SELECT f.id AS flow_id FROM flows f
          LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=?
          WHERE f.id IN ${visibleFlowIds}
            AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id=? AND c.state='active' AND c.archived_at IS NULL)
            AND f.state='active' AND f.archived_at IS NULL
            AND (cf.flow_id IS NULL OR cf.state='active')
            AND COALESCE(cf.collect_clicks,f.collect_clicks)=1`,
        [campaignId, campaignId, campaignId, campaignId],
      ),
    ]);
  } catch {
    return partialSideEffectControls();
  }
  const settings = reads[0]?.results?.[0];
  const flows = reads[1]?.results;
  if (reads.some((read) => !read.success) || !settings || !Array.isArray(flows)) return partialSideEffectControls();
  const privacy = settingAllowed(settings.privacy_key, settings.privacy_value, "allowCollectingData", defaultPrivacy);
  const cookies = settingAllowed(settings.main_key, settings.main_value, "trackingCookies", defaultTrackingCookies);
  const collectingFlowIds = flows.map((row) => String(row.flow_id));
  if (collectingFlowIds.length === 0) return { status: "empty", privacy, cookies };
  return { status: "ok", privacy, cookies, collectingFlowIds };
}

const sideEffectControlsCache = new TieredCache<string, DeliverySideEffectControls>({
  ttlMs: 60_000,
  maxEntries: 512,
});

/**
 * Tiered-cached (`L0 + Singleflight + KV`) wrapper for `loadDeliverySideEffectControls`,
 * sharded by `(campaignId, liveConfigVersion, campaignEpoch)`.
 */
export async function loadDeliverySideEffectControlsCached(
  env: Env,
  campaignId: string,
): Promise<DeliverySideEffectControls> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    return loadDeliverySideEffectControls(env.DB, campaignId);
  }
  const [version, epoch] = await Promise.all([readLiveConfigVersion(env), readCampaignEpoch(env, campaignId)]);
  if (!version || epoch.status === "unavailable") {
    return loadDeliverySideEffectControls(env.DB, campaignId);
  }
  const cacheKey = `side-effects:v1:${campaignId}:${version}:${epoch.token ?? "0"}`;
  const result = await sideEffectControlsCache.get(cacheKey, async () => {
    try {
      const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
      if (raw) {
        const parsed = JSON.parse(raw) as DeliverySideEffectControls;
        if (parsed && (parsed.status === "ok" || parsed.status === "empty")) return parsed;
      }
    } catch {
      // KV 读失败回退 D1
    }
    const fresh = await loadDeliverySideEffectControls(env.DB, campaignId);
    if (fresh.status !== "partial") {
      const ttl = liveConfigCacheTtlSeconds(env);
      try {
        await kv.put(cacheKey, JSON.stringify(fresh), { expirationTtl: ttl });
      } catch {
        // KV 写失败不阻断返回
      }
    }
    return fresh;
  });
  if (result.status === "partial") sideEffectControlsCache.invalidate(cacheKey);
  return result;
}

/** Queries current flow authority, campaign parameters, and privacy/main settings from D1. */
export async function currentFlow(db: D1Database, version: FlowDeliveryVersion): Promise<CurrentFlow | null> {
  return storage(() =>
    queryOne<CurrentFlow>(
      primary(db),
      `
    SELECT COALESCE(cf.collect_clicks,f.collect_clicks) AS collect_clicks,c.parameters,c.use_title_as_keyword,
      p.key AS privacy_key,p.value AS privacy_value,m.key AS main_key,m.value AS main_value
    FROM flows f JOIN campaigns c ON c.id=?
    LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=c.id
    LEFT JOIN app_settings p ON p.key='privacy' LEFT JOIN app_settings m ON m.key='main'
    WHERE f.id=? AND c.state='active' AND c.archived_at IS NULL AND f.archived_at IS NULL
      AND f.landing_offer_mode=?
      AND (CASE WHEN cf.campaign_id IS NULL THEN f.state
        WHEN f.state='active' AND cf.state='active' THEN 'active' ELSE 'inactive' END)='active'
      AND COALESCE(f.direct_url,'')='' AND COALESCE(f.action_type,'')=''
      AND (cf.flow_id IS NOT NULL OR (f.campaign_id=c.id
        AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id=f.id)))
  `,
      [version.campaignId, version.flowId, version.mode],
    ),
  );
}

const currentFlowCache = new TieredCache<string, CurrentFlow | null>({
  ttlMs: 60_000,
  maxEntries: 512,
});

/**
 * Tiered-cached (`L0 + Singleflight + KV`) lookup for `currentFlow`,
 * sharded by `(campaignId, flowId, mode, liveConfigVersion, campaignEpoch)`.
 */
export async function loadCurrentFlowCached(env: Env, version: FlowDeliveryVersion): Promise<CurrentFlow | null> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    return currentFlow(env.DB, version);
  }
  try {
    const [cfgVersion, epoch] = await Promise.all([
      readLiveConfigVersion(env),
      readCampaignEpoch(env, version.campaignId),
    ]);
    if (!cfgVersion || epoch.status === "unavailable") {
      return currentFlow(env.DB, version);
    }
    const cacheKey = `current-flow:v1:${version.campaignId}:${version.flowId}:${version.mode}:${cfgVersion}:${epoch.token ?? "0"}`;
    const result = await currentFlowCache.get(cacheKey, async () => {
      try {
        const raw = await kv.get(cacheKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
        if (raw) {
          const parsed = JSON.parse(raw) as CurrentFlow;
          if (parsed && typeof parsed.collect_clicks === "number") return parsed;
        }
      } catch {
        // KV 读失败回退 D1
      }
      const fresh = await currentFlow(env.DB, version);
      if (fresh !== null) {
        const ttl = liveConfigCacheTtlSeconds(env);
        try {
          await kv.put(cacheKey, JSON.stringify(fresh), { expirationTtl: ttl });
        } catch {
          // KV 写失败不阻断返回
        }
      }
      return fresh;
    });
    return result;
  } catch {
    return currentFlow(env.DB, version);
  }
}
