/**
 * @module live-config-cache/invalidation
 * @description Targeted epoch-based cache invalidation (`invalidateConfigForEntity`,
 * `invalidateConfigForEntities`, `invalidateLiveClickConfig`) with dependency classification
 * and conservative global version bump fallback.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { prepareStmt } from "../../infra/db";
import type { Env } from "../../types";
import { flowCampaignReferencesSql } from "../flow-visibility";
import { computeLandingBundlePurgeKeys, resetLandingEntryBundleCache } from "../landing-entry-bundle";
import { deleteL1Snapshot } from "../live-config-l1";
import { publishLiveConfigManifest, purgeLiveConfigTieredUrls } from "../livecfg-serve-token";
import { deleteCampaignMemoEntries, landingEpochMemo, offerEpochMemo, setVersionMemo } from "./memo-state";
import { bumpLiveConfigVersion, prewarmCampaignConfig } from "./prewarm";
import { bumpCampaignEpochWithToken, bumpEntityEpoch, readVersionForInvalidation } from "./selectors";
import { clearSharedFlowMemosForIds } from "./memo-state";
import {
  kv,
  landingEpochKey,
  liveConfigCacheKey,
  MAX_TARGETED,
  NETWORK_OFFER_BATCH,
  offerEpochKey,
  type AffectedSet,
  type ReadRows,
} from "./types";

async function resolveLandingBundlePurgeKeysForCampaigns(env: Env, campaignIds: readonly string[]): Promise<string[]> {
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (!secret || !env.DB || campaignIds.length === 0) return [];
  try {
    const placeholders = campaignIds.map(() => "?").join(",");
    const [aliasRes, hostRes] = await Promise.all([
      prepareStmt(
        env.DB,
        `SELECT alias FROM campaigns WHERE CAST(id AS TEXT) IN (${placeholders}) AND alias IS NOT NULL AND alias <> ''`,
        [...campaignIds],
      ).all<{ alias?: string | null }>(),
      prepareStmt(env.DB, "SELECT hostname FROM domains WHERE archived_at IS NULL AND hostname IS NOT NULL LIMIT 20", []).all<{
        hostname?: string | null;
      }>(),
    ]);
    const aliases = (aliasRes.results ?? [])
      .map((r) => (typeof r.alias === "string" ? r.alias.trim() : ""))
      .filter(Boolean);
    if (aliases.length === 0) return [];
    const hosts = (hostRes.results ?? [])
      .map((r) => (typeof r.hostname === "string" ? r.hostname.trim() : ""))
      .filter(Boolean);
    return await computeLandingBundlePurgeKeys(secret, aliases, hosts);
  } catch {
    return [];
  }
}

async function clearCampaignL1AndTiered(
  env: Env,
  version: string | null,
  targets: Array<{ campaignId: string; token: string }>,
): Promise<void> {
  const cacheBase = env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : undefined;
  const epochPatch: Record<string, string | null> = {};
  for (const { campaignId, token } of targets) epochPatch[campaignId] = token;
  const cids = targets.map(({ campaignId }) => campaignId);
  const [, extraBundleKeys] = await Promise.all([
    Promise.all([
      ...targets.map(({ campaignId }) => deleteL1Snapshot(campaignId, cacheBase)),
      ...(version !== null ? [publishLiveConfigManifest(env, version, epochPatch).catch(() => false)] : []),
    ]),
    resolveLandingBundlePurgeKeysForCampaigns(env, cids),
  ]);
  await purgeLiveConfigTieredUrls(env, cids, extraBundleKeys).catch(() => false);
}

/** 批量定向失效：一次版本直读；每个受影响 Campaign 换新代次并清理旧键；若数量可控则主动推新配置到 R2/KV。 */
async function invalidateCampaigns(env: Env, campaignIds: string[], caller: string = "invalidation"): Promise<void> {
  resetLandingEntryBundleCache();
  const version = await readVersionForInvalidation(env);
  setVersionMemo({ at: Date.now(), value: version });
  const cache = kv(env);
  const prewarmTargets: Array<{ campaignId: string; token: string }> = [];
  for (const campaignId of campaignIds) {
    const token = await bumpCampaignEpochWithToken(env, campaignId);
    if (!token) {
      console.warn({ event: "livecfg_invalidation_epoch_bump_failed" });
      await conservativeInvalidationFallback(env, "epoch-bump-failed", caller);
      return;
    }
    if (version) deleteCampaignMemoEntries(version, campaignId);
    if (version && cache && typeof cache.delete === "function") {
      try {
        await cache.delete(liveConfigCacheKey(version, campaignId));
      } catch {
        console.warn({ event: "livecfg_cache_invalidate_failed", campaignId });
      }
    }
    prewarmTargets.push({ campaignId, token });
  }
  const willPrewarm = version !== null && Boolean(env.DB) && prewarmTargets.length > 0 && prewarmTargets.length <= 5;
  if (willPrewarm && version !== null) {
    const cids = prewarmTargets.map(({ campaignId }) => campaignId);
    const [, extraBundleKeys] = await Promise.all([
      Promise.all(
        prewarmTargets.map(({ campaignId, token }) =>
          prewarmCampaignConfig(env, version, token, campaignId, { publishManifest: false, purgeTiered: false }),
        ),
      ),
      resolveLandingBundlePurgeKeysForCampaigns(env, cids),
    ]);
    const epochPatch: Record<string, string | null> = {};
    for (const { campaignId, token } of prewarmTargets) epochPatch[campaignId] = token;
    await publishLiveConfigManifest(env, version, epochPatch).catch(() => false);
    await purgeLiveConfigTieredUrls(env, cids, extraBundleKeys).catch(() => false);
  } else {
    await clearCampaignL1AndTiered(env, version, prewarmTargets);
  }
}

/**
 * 主动失效（单 campaign）：为受影响 Campaign 写入新代次（旧代 memo/KV/Cache 键立即不可达）。
 * 代次写失败 → 保守全局 bump（服务降级为全量失效，绝不静默保留旧值）。
 * 保留本函数供精确清理与旧调用兼容；批量入口见 {@link invalidateConfigForEntity}。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Optional campaign identifier (no-op if omitted).
 * @param caller - Stable caller enum for structured logging on fallback.
 * @returns Promise that resolves once invalidation completes.
 */
export async function invalidateLiveClickConfig(
  env: Env,
  campaignId?: string,
  caller: string = "invalidation",
): Promise<void> {
  if (!campaignId) return;
  await invalidateCampaigns(env, [campaignId], caller);
}

function accumulateCampaigns(target: Set<string>, rows: string[]): boolean {
  for (const cid of rows) {
    if (target.has(cid)) continue;
    if (target.size >= MAX_TARGETED) return true;
    target.add(cid);
  }
  return false;
}

function isRowField(row: unknown, field: string): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const value = (row as Record<string, unknown>)[field];
  return typeof value === "string" || typeof value === "number";
}

function chunkBy<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

async function queryIdField(db: D1Database, field: string, sql: string, params: unknown[]): Promise<ReadRows> {
  try {
    const res = await prepareStmt(db, sql, params).all<Record<string, unknown>>();
    if (!res || res.success !== true || !Array.isArray(res.results)) return { ok: false };
    const rows: string[] = [];
    for (const row of res.results) {
      if (!isRowField(row, field)) return { ok: false };
      const value = String(row[field]);
      if (value) rows.push(value);
    }
    return { ok: true, rows };
  } catch {
    return { ok: false };
  }
}

async function resolveFlowCampaigns(db: D1Database, rawFlowIds: string[]): Promise<AffectedSet> {
  const unique = [...new Set(rawFlowIds.filter(Boolean))];
  const campaigns = new Set<string>();
  for (const chunk of chunkBy(unique, 49)) {
    const placeholders = chunk.map(() => "?").join(",");
    const got = await queryIdField(db, "campaign_id", flowCampaignReferencesSql(placeholders), [...chunk, ...chunk]);
    if (!got.ok) return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    if (accumulateCampaigns(campaigns, got.rows)) return { status: "incomplete", stage: "targeted-overflow" };
  }
  return { status: "complete", ids: [...campaigns] };
}

function mergeAffected(first: string[], second: string[]): AffectedSet {
  const merged = new Set<string>();
  if (accumulateCampaigns(merged, first)) return { status: "incomplete", stage: "targeted-overflow" };
  if (accumulateCampaigns(merged, second)) return { status: "incomplete", stage: "targeted-overflow" };
  return { status: "complete", ids: [...merged] };
}

async function affectedByOffer(db: D1Database, id: string): Promise<AffectedSet> {
  const referencing = await queryIdField(
    db,
    "id",
    `SELECT id FROM flows WHERE offer_id = ?
     UNION SELECT flow_id AS id FROM flow_offer_pool WHERE offer_id = ?
     UNION SELECT flow_id AS id FROM flow_schema_rows WHERE offer_id = ?`,
    [id, id, id],
  );
  if (!referencing.ok) return { status: "incomplete", stage: "offer-refs-union-failed" };
  const [flowCams, defaults] = await Promise.all([
    resolveFlowCampaigns(db, referencing.rows),
    queryIdField(db, "campaign_id", "SELECT id AS campaign_id FROM campaigns WHERE default_offer_id=?", [id]),
  ]);
  if (flowCams.status !== "complete") return flowCams;
  if (!defaults.ok) return { status: "incomplete", stage: "default-offer-refs-failed" };
  return mergeAffected(flowCams.ids, defaults.rows);
}

async function affectedByLanding(db: D1Database, id: string): Promise<AffectedSet> {
  const referencing = await queryIdField(
    db,
    "id",
    `SELECT id FROM flows WHERE landing_id = ?
     UNION SELECT flow_id AS id FROM flow_landing_pool WHERE landing_id = ?
     UNION SELECT flow_id AS id FROM flow_schema_rows WHERE landing_id = ?`,
    [id, id, id],
  );
  if (!referencing.ok) return { status: "incomplete", stage: "landing-refs-union-failed" };
  return resolveFlowCampaigns(db, referencing.rows);
}

async function affectedByNetwork(db: D1Database, id: string): Promise<AffectedSet> {
  const offers = await queryIdField(db, "id", "SELECT id FROM offers WHERE network_id = ? LIMIT 51", [id]);
  if (!offers.ok) return { status: "incomplete", stage: "network-offers-read-failed" };
  if (offers.rows.length > NETWORK_OFFER_BATCH) return { status: "incomplete", stage: "network-offers-truncated" };
  if (offers.rows.length === 0) return { status: "complete", ids: [] };
  const referencing: string[] = [];
  for (const chunk of chunkBy(offers.rows, 33)) {
    const placeholders = chunk.map(() => "?").join(",");
    const got = await queryIdField(
      db,
      "id",
      `SELECT id FROM flows WHERE offer_id IN (${placeholders})
       UNION SELECT flow_id AS id FROM flow_offer_pool WHERE offer_id IN (${placeholders})
       UNION SELECT flow_id AS id FROM flow_schema_rows WHERE offer_id IN (${placeholders})`,
      [...chunk, ...chunk, ...chunk],
    );
    if (!got.ok) return { status: "incomplete", stage: "offer-in-refs-failed" };
    for (const flowId of got.rows) referencing.push(flowId);
  }
  const fc = await resolveFlowCampaigns(db, referencing);
  if (fc.status !== "complete") return fc;
  const offerPlaceholders = offers.rows.map(() => "?").join(",");
  const defaults = await queryIdField(
    db,
    "campaign_id",
    `SELECT id AS campaign_id FROM campaigns WHERE default_offer_id IN (${offerPlaceholders})`,
    offers.rows,
  );
  if (!defaults.ok) return { status: "incomplete", stage: "default-offer-refs-failed" };
  return mergeAffected(fc.ids, defaults.rows);
}

async function affectedCampaignIds(env: Env, entity: string, id: string): Promise<AffectedSet> {
  if (!env.DB || !id) return { status: "incomplete", stage: "db-unavailable" };
  const db = env.DB;
  if (entity === "campaigns") return { status: "complete", ids: [id] };
  if (entity === "flows") return resolveFlowCampaigns(db, [id]);
  if (entity === "offers") return affectedByOffer(db, id);
  if (entity === "landings") return affectedByLanding(db, id);
  if (entity === "sources") {
    const rows = await queryIdField(
      db,
      "campaign_id",
      "SELECT id AS campaign_id FROM campaigns WHERE default_source_id=?",
      [id],
    );
    if (!rows.ok) return { status: "incomplete", stage: "default-source-refs-failed" };
    return mergeAffected(rows.rows, []);
  }
  if (entity === "networks") return affectedByNetwork(db, id);
  return { status: "incomplete", stage: "entity-unsupported" };
}

/**
 * #445/#630 定向失效：只换受影响 Campaign 的失效代次（KV token），旧代 memo/KV/Cache 键立即不可达，
 * 影响面无法确定、引用过多、KV 写失败或开关要求时回退全局 bump（保守，绝不放行陈旧路由）。
 *
 * @param env - Worker environment bindings.
 * @param entity - Entity table/type (`campaigns`, `flows`, `offers`, `landings`, `networks`, `sources`).
 * @param id - Mutated entity identifier.
 * @param caller - Stable caller enum for structured logging on fallback.
 * @returns Promise that resolves once targeted invalidation or fallback completes.
 */
export async function invalidateConfigForEntity(
  env: Env,
  entity: string,
  id: string,
  caller: string = "invalidation",
): Promise<void> {
  return invalidateConfigForEntities(env, entity, [id], caller);
}

/**
 * #665 P3：批量定向失效——把批量编辑/改状态涉及的多条实体合并为一次去重 Campaign 失效（最多 1 次全局 bump），
 * 避免循环逐条触发全局 `livecfg:v1:version` 写冲击 KV 单键 1/s 限制。
 *
 * @param env - Worker environment bindings.
 * @param entity - Entity table/type (`campaigns`, `flows`, `offers`, `landings`, `networks`, `sources`).
 * @param rawIds - List of mutated entity identifiers.
 * @param caller - Stable caller enum for structured logging on fallback.
 * @returns Promise that resolves once batch invalidation or fallback completes.
 */
async function bumpEntityEpochsForInvalidation(env: Env, entity: string, ids: readonly string[]): Promise<boolean> {
  if (entity === "offers") {
    const ok = await Promise.all(ids.map((id) => bumpEntityEpoch(env, offerEpochMemo, offerEpochKey, id)));
    return ok.every(Boolean);
  }
  if (entity === "landings") {
    const ok = await Promise.all(ids.map((id) => bumpEntityEpoch(env, landingEpochMemo, landingEpochKey, id)));
    return ok.every(Boolean);
  }
  if (entity === "flows") {
    // SharedFlowBlockV3 is content-addressed (immutable per body hash): no epoch to bump; just drop isolate memos.
    clearSharedFlowMemosForIds(ids);
    return true;
  }
  return true;
}

export async function invalidateConfigForEntities(
  env: Env,
  entity: string,
  rawIds: readonly string[],
  caller: string = "invalidation",
): Promise<void> {
  const ids = [...new Set(rawIds.filter(Boolean))];
  if (ids.length === 0) return;
  if (env.CLICK_CACHE_INVALIDATION === "global") {
    return bumpLiveConfigVersion(env, { caller, reason: "global_switch" });
  }
  const mergedCampaigns = new Set<string>();
  for (const id of ids) {
    let affected: AffectedSet;
    try {
      affected = await affectedCampaignIds(env, entity, id);
    } catch {
      return conservativeInvalidationFallback(env, "unexpected-classification", caller);
    }
    if (affected.status !== "complete") return conservativeInvalidationFallback(env, affected.stage, caller);
    for (const cid of affected.ids) {
      mergedCampaigns.add(cid);
      if (mergedCampaigns.size > MAX_TARGETED)
        return conservativeInvalidationFallback(env, "targeted-overflow", caller);
    }
  }
  if (mergedCampaigns.size === 0) return;
  if (!(await bumpEntityEpochsForInvalidation(env, entity, ids))) {
    return conservativeInvalidationFallback(env, "entity-epoch-bump-failed", caller);
  }
  await invalidateCampaigns(env, [...mergedCampaigns], caller);
}

/** 保守回退：部分失败不得把已知子集计为成功；事件只含稳定枚举 stage，不带原始错误/参数/token/ID。 */
function conservativeInvalidationFallback(env: Env, stage: string, caller: string = "invalidation"): Promise<void> {
  console.warn({ event: "livecfg_invalidation_incomplete", stage });
  return bumpLiveConfigVersion(env, { caller, reason: stage });
}
