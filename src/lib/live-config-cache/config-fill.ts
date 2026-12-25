/**
 * @module live-config-cache/config-fill
 * @description Fire-and-forget cache fill helper (`fillConfigCache`) that splits a freshly
 * loaded `LiveConfig` into single-track `livecfg:v3` shared blocks + slim `CampaignDecisionBlockV3`.
 */
import { configL1SnapshotEnabled, configL1SnapshotTtlSeconds } from "../env-tuning";
import { writeL1Snapshot, type LiveConfigL1Snapshot } from "../live-config-l1";
import {
  publishLiveConfigManifest,
  publishLiveConfigTieredSnapshot,
  resolveLiveConfigTieredOrigin,
} from "../livecfg-serve-token";
import { getEpochRevision, memoSet } from "./memo-state";
import { splitLiveConfigV3, type CampaignDecisionBlockV3 } from "./shared-blocks";
import { areSharedBlocksPublishedFresh, publishSharedBlocksV3 } from "./shared-blocks-store";
import { contentWriteTtlSeconds, liveConfigCacheTtlSeconds, writeApiJson } from "./ttl-and-codecs";
import { kv, liveConfigLatestKey, type FillConfigArgs } from "./types";

function enqueueCampaignBlockWrites(a: FillConfigArgs, campaignBlock: CampaignDecisionBlockV3): Promise<unknown>[] {
  const cache = kv(a.env);
  const ttlSeconds = liveConfigCacheTtlSeconds(a.env);
  const kvTtlSeconds = contentWriteTtlSeconds(a.env);
  const tasks: Promise<unknown>[] = [writeApiJson(a.apiUrl, campaignBlock, ttlSeconds).catch(() => {})];
  if (cache && typeof cache.put === "function") {
    tasks.push(cache.put(a.kvKey, JSON.stringify(campaignBlock), { expirationTtl: kvTtlSeconds }).catch(() => {}));
  }
  if (configL1SnapshotEnabled(a.env)) {
    const snap: LiveConfigL1Snapshot<CampaignDecisionBlockV3> = {
      version: a.version,
      token: a.token,
      config: campaignBlock,
    };
    tasks.push(
      writeL1Snapshot<CampaignDecisionBlockV3>(
        a.campaignId,
        a.cacheBase,
        snap,
        configL1SnapshotTtlSeconds(a.env),
      ).catch(() => {}),
      publishLiveConfigTieredSnapshot(a.env, a.campaignId, snap).catch(() => false),
      publishLiveConfigManifest(a.env, a.version, { [a.campaignId]: a.token }).catch(() => false),
    );
    if (!resolveLiveConfigTieredOrigin(a.env) && cache && typeof cache.put === "function") {
      tasks.push(
        cache
          .put(liveConfigLatestKey(a.campaignId), JSON.stringify(snap), { expirationTtl: kvTtlSeconds })
          .catch(() => {}),
      );
    }
  }
  return tasks;
}

/**
 * Populates isolate memo immediately and persists deduplicated v3 shared blocks
 * (`GlobalRulesBlockV3`, `SharedFlowBlockV3`) + slim `CampaignDecisionBlockV3` in background.
 * When `defer` is provided and shared blocks are not yet freshly published, shared blocks are
 * committed strictly BEFORE the slim campaign block so cold readers always find referenced blocks.
 */
export function fillConfigCache(a: FillConfigArgs): void {
  if (!a.config || getEpochRevision() !== a.revisionAtFill) return;
  memoSet(a.memoKey, a.config);
  const { campaignBlock, globalBlock, sharedFlows } = splitLiveConfigV3(a.version, a.config);
  const sharedFresh = areSharedBlocksPublishedFresh(a.env, a.version, sharedFlows);

  if (a.defer && !sharedFresh) {
    const ordered = publishSharedBlocksV3(a.env, a.version, globalBlock, sharedFlows, a.cacheBase)
      .then(() => {
        if (getEpochRevision() !== a.revisionAtFill) return;
        return Promise.all(enqueueCampaignBlockWrites(a, campaignBlock));
      })
      .catch(() => {});
    a.defer(ordered);
    return;
  }

  const sharedTask = publishSharedBlocksV3(a.env, a.version, globalBlock, sharedFlows, a.cacheBase).catch(() => {});
  const tasks = [sharedTask, ...enqueueCampaignBlockWrites(a, campaignBlock)];
  if (a.defer) for (const task of tasks) a.defer(task);
  else for (const task of tasks) void task;
}
