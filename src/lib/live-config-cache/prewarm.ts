/**
 * @module live-config-cache/prewarm
 * @description Global version bump (`bumpLiveConfigVersion`) with structured caller/reason logging
 * and push-on-write / cron campaign config prewarming (`prewarmCampaignLiveConfig`).
 */
import type { Env } from "../../types";
import { compileBundleFromLiveConfig } from "../click-kernel-canary";
import { publishClickKernelBundle } from "../click-kernel-store";
import { configL1SnapshotEnabled, configL1SnapshotTtlSeconds, contentKvCacheTtlSeconds } from "../env-tuning";
import { loadLiveClickConfig } from "../live-click-config";
import { writeL1Snapshot, type LiveConfigL1Snapshot } from "../live-config-l1";
import {
  publishLiveConfigManifest,
  publishLiveConfigTieredSnapshot,
  purgeLiveConfigTieredUrls,
  resolveLiveConfigTieredOrigin,
} from "../livecfg-serve-token";
import { bumpEpochRevision, clearMemosOnBump, memoSet } from "./memo-state";
import { readCampaignEpoch, readVersionForInvalidation } from "./selectors";
import type { CampaignDecisionBlockV3 } from "./shared-blocks";
import { splitAndPublishSharedBlocksV3 } from "./shared-blocks-store";
import { contentWriteTtlSeconds, liveConfigCacheTtlSeconds, writeApiJson } from "./ttl-and-codecs";
import {
  epochScopedApiUrl,
  epochScopedNames,
  kv,
  liveConfigLatestKey,
  liveConfigVersionKey,
  type BumpLiveConfigVersionOptions,
  type LiveConfigBumpCaller,
  type PrewarmOutcome,
} from "./types";

const BUMP_CALLERS: ReadonlySet<string> = new Set<LiveConfigBumpCaller>([
  "admin",
  "archive",
  "dev_fixture",
  "flow_drafts",
  "flow_favourites",
  "invalidation",
  "offer_sync",
  "settings",
  "v1",
  "unknown",
]);

const BUMP_REASONS: ReadonlySet<string> = new Set([
  "clear",
  "db-unavailable",
  "default-offer-refs-failed",
  "default-source-refs-failed",
  "delete",
  "entity-epoch-bump-failed",
  "entity-unsupported",
  "epoch-bump-failed",
  "fixture_reset",
  "flow-campaign-refs-failed",
  "global_switch",
  "landing-refs-union-failed",
  "network-offers-read-failed",
  "network-offers-truncated",
  "offer-in-refs-failed",
  "offer-refs-union-failed",
  "restore",
  "retention_purge",
  "settings_bots",
  "targeted-overflow",
  "unexpected-classification",
  "unknown",
]);

/** 日志字段只允许白名单稳定枚举；任何未登记/调用方误传的原始值一律记 unknown（不泄露 error/token/参数）。 */
function stableBumpLogField(value: string | undefined, allowed: ReadonlySet<string>): string {
  return value !== undefined && allowed.has(value) ? value : "unknown";
}

/**
 * 管理写路径成功后的全局版本 bump：覆写新随机 token（best-effort，失败 TTL 兜底）。
 * 结构化日志带 `caller`/`reason`（仅白名单稳定枚举）：用于核实生产是否存在 Cron/offer-sync 等
 * 隐性全局 bump；不记录 token、原始错误或请求参数。
 *
 * @param env - Worker environment bindings.
 * @param options - Optional caller and reason enum labels for structured logging.
 * @returns Promise that resolves once the version bump and memo clear complete.
 */
export async function bumpLiveConfigVersion(env: Env, options: BumpLiveConfigVersionOptions = {}): Promise<void> {
  const caller = stableBumpLogField(options.caller, BUMP_CALLERS);
  const reason = stableBumpLogField(options.reason, BUMP_REASONS);
  // 全局换代也推进本 isolate 修订：在途重验/回填不得用旧代次覆盖换代后的 memo/L1。
  bumpEpochRevision();
  const cache = kv(env);
  const token = crypto.randomUUID();
  if (!cache || typeof cache.put !== "function") {
    console.warn({ event: "livecfg_cache_version_bump_failed", caller, reason });
    clearMemosOnBump(null);
    return;
  }
  let bumped = false;
  try {
    await cache.put(liveConfigVersionKey, token);
    bumped = true;
    console.log({ event: "livecfg_cache_version_bump", caller, reason });
    clearMemosOnBump(token);
  } catch {
    console.warn({ event: "livecfg_cache_version_bump_failed", caller, reason });
    clearMemosOnBump(null);
  }
  if (bumped) {
    await publishLiveConfigManifest(env, token).catch(() => false);
    await purgeLiveConfigTieredUrls(env).catch(() => false);
  }
  if (bumped && env.DB) {
    // 方案 2 兜底（2026-12-09）：全局/fallback bump 后 fire-and-forget 预热全部 active campaign。
    // 动态 import 以断开 live-config-prewarm → 本模块的循环依赖。
    void import("../live-config-prewarm").then((m) => m.prewarmActiveCampaignConfigs(env)).catch(() => {});
  }
}

/**
 * #perf 措施 3（Push-on-Write 主动推缓存）：保存换新代次后，立刻从 D1 primary 读出最新配置并预写进新代次 KV 键，
 * 避免保存后真实用户的第一次点击还要经历跨洲回源 D1 的冷启动耗时。best-effort，失败静默（不抛错）。
 *
 * @param env - Worker environment bindings.
 * @param version - Authoritative global version token.
 * @param token - Campaign epoch token (or `null` when unbumped).
 * @param campaignId - Campaign identifier.
 * @returns Three-state {@link PrewarmOutcome} (`"written" | "unavailable" | "failed"`).
 */
function enqueueL1SnapshotWrites(
  env: Env,
  cache: NonNullable<ReturnType<typeof kv>>,
  version: string,
  token: string | null,
  campaignId: string,
  block: CampaignDecisionBlockV3,
  cacheBase: string | undefined,
  kvTtlSeconds: number,
  writeTasks: Promise<unknown>[],
): Promise<boolean> {
  const snap: LiveConfigL1Snapshot<CampaignDecisionBlockV3> = { version, token, config: block };
  const snapshotPromise = publishLiveConfigTieredSnapshot(env, campaignId, snap).catch(() => false);
  writeTasks.push(
    writeL1Snapshot<CampaignDecisionBlockV3>(campaignId, cacheBase, snap, configL1SnapshotTtlSeconds(env)),
    snapshotPromise,
  );
  if (!resolveLiveConfigTieredOrigin(env)) {
    writeTasks.push(cache.put(liveConfigLatestKey(campaignId), JSON.stringify(snap), { expirationTtl: kvTtlSeconds }));
  }
  return snapshotPromise;
}

async function finalizeTieredPublish(
  env: Env,
  version: string,
  token: string | null,
  campaignId: string,
  snapshotPromise: Promise<boolean> | null,
  opts?: { publishManifest?: boolean; purgeTiered?: boolean },
): Promise<void> {
  const snapshotOk = snapshotPromise ? await snapshotPromise : true;
  const shouldPublishManifest =
    snapshotPromise !== null && opts?.publishManifest !== false && (snapshotOk || !resolveLiveConfigTieredOrigin(env));
  if (shouldPublishManifest) {
    await publishLiveConfigManifest(env, version, { [campaignId]: token }).catch(() => false);
  }
  if (opts?.purgeTiered !== false) {
    await purgeLiveConfigTieredUrls(env, [campaignId]).catch(() => false);
  }
}

export async function prewarmCampaignConfig(
  env: Env,
  version: string,
  token: string | null,
  campaignId: string,
  opts?: { publishManifest?: boolean; purgeTiered?: boolean },
): Promise<PrewarmOutcome> {
  if (!env.DB) return "unavailable";
  const cache = kv(env);
  if (!cache || typeof cache.put !== "function") return "unavailable";
  try {
    const config = await loadLiveClickConfig(env.DB, campaignId, "primary");
    if (!config) return "unavailable";
    const { memoKey, kvKey } = epochScopedNames(version, token, campaignId);
    memoSet(memoKey, config);
    const ttlSeconds = liveConfigCacheTtlSeconds(env);
    const kvTtlSeconds = contentWriteTtlSeconds(env);
    const cacheBase = env.TRACKER_ORIGIN ? env.TRACKER_ORIGIN.replace(/\/$/, "") : undefined;
    const apiUrl = epochScopedApiUrl(version, token, campaignId, cacheBase);
    const bundleEpoch = token ? `${version}:${token}` : version;
    // Publish deduplicated shared blocks (GlobalRulesBlockV3 + SharedFlowBlockV3) BEFORE
    // publishing the slim CampaignDecisionBlockV3 so cold readers always find referenced blocks.
    const campaignBlock = await splitAndPublishSharedBlocksV3(env, version, config, cacheBase);
    const writeTasks: Promise<unknown>[] = [
      cache.put(kvKey, JSON.stringify(campaignBlock), { expirationTtl: kvTtlSeconds }),
      writeApiJson(apiUrl, campaignBlock, ttlSeconds),
      publishClickKernelBundle(cache, compileBundleFromLiveConfig(campaignId, bundleEpoch, config), kvTtlSeconds).catch(
        () => false,
      ),
    ];
    const snapshotPromise = configL1SnapshotEnabled(env)
      ? enqueueL1SnapshotWrites(
          env,
          cache,
          version,
          token,
          campaignId,
          campaignBlock,
          cacheBase,
          kvTtlSeconds,
          writeTasks,
        )
      : null;
    await Promise.all(writeTasks);
    await finalizeTieredPublish(env, version, token, campaignId, snapshotPromise, opts);
    return "written";
  } catch {
    /* 预热失败不影响保存或后续点击（点击侧仍会按 miss 回源兜底）。 */
    return "failed";
  }
}

export interface PrewarmCampaignLiveConfigOptions {
  /** 已在批处理外层读好的全局 version，避免 N 次重复读 KV。 */
  version?: string;
  /** 若当前 version:epoch 对应的 KV 内容键已存在则直接跳过（0 D1 读、0 bundle 编译、0 KV 写）。 */
  skipIfKvPresent?: boolean;
}

/**
 * 预热单个 Campaign 的 live config（保存路径与 Cron 定时预热共用）：
 * 读权威选择器（version + 当前代次）→ 从 D1 primary 读最新配置 → 并行写 KV + Cache API + L1 快照。
 * **不**改代次、不触发失效。返回三态，调用方据此计数（永不抛错）。
 *
 * @param env - Worker environment bindings.
 * @param campaignId - Campaign identifier.
 * @param opts - Optional pre-fetched version and skip-if-present guard.
 * @returns Three-state {@link PrewarmOutcome} (`"written" | "unavailable" | "failed"`).
 */
export async function prewarmCampaignLiveConfig(
  env: Env,
  campaignId: string,
  opts: PrewarmCampaignLiveConfigOptions = {},
): Promise<PrewarmOutcome> {
  if (!campaignId || !env.DB) return "unavailable";
  const version = opts.version ?? (await readVersionForInvalidation(env));
  if (!version) return "unavailable";
  const epoch = await readCampaignEpoch(env, campaignId);
  if (epoch.status !== "known") return "unavailable";
  if (opts.skipIfKvPresent) {
    const cache = kv(env);
    if (cache && typeof cache.get === "function") {
      const { kvKey } = epochScopedNames(version, epoch.token, campaignId);
      try {
        const existing = await cache.get(kvKey, { cacheTtl: contentKvCacheTtlSeconds(env) });
        if (existing !== null) return "unavailable";
      } catch {
        // KV 读失败时继续走回源补写，不静默丢预热
      }
    }
  }
  return prewarmCampaignConfig(env, version, epoch.token, campaignId);
}

/** KV 键：Cron 预热游标（#1187 F5），仅在活跃 Campaign 超过单轮上限时写入，避免尾部 Campaign 永久饿死。 */
export const prewarmCursorKey = "livecfg:prewarm:cursor";

const PREWARM_CURSOR_TTL_SECONDS = 86_400;

/** 读取上一轮 Cron 预热留下的末尾 Campaign id 游标（best-effort，缺失或异常返回 null）。 */
export async function readPrewarmCursor(env: Env): Promise<string | null> {
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function") return null;
  try {
    const raw = await cache.get(prewarmCursorKey);
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/** 写入或清理 Cron 预热游标（best-effort，永不抛错）。 */
export async function writePrewarmCursor(env: Env, cursor: string | null): Promise<void> {
  const cache = kv(env);
  if (!cache) return;
  try {
    if (cursor && cursor.trim().length > 0) {
      if (typeof cache.put === "function") {
        await cache.put(prewarmCursorKey, cursor.trim(), { expirationTtl: PREWARM_CURSOR_TTL_SECONDS });
      }
      return;
    }
    if (typeof cache.delete === "function") {
      await cache.delete(prewarmCursorKey);
    }
  } catch {
    /* 游标写删失败不影响本轮预热结果 */
  }
}
