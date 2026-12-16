/**
 * @module live-config-cache/ttl-and-codecs
 * @description Single-source TTL resolution (`CLICK_CONFIG_CACHE_TTL`), payload validators/parsers,
 * and named Cache API JSON helpers for live-config-cache.
 */
import type { Env } from "../../types";
import { contentKvCacheTtlSeconds } from "../env-tuning";
import { readCacheJson, writeCacheJson } from "../livecfg-cache-store";
import { getRuntimeTunablesSync } from "../runtime-tunables";
import { DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS, type LandingHtmlValue, type LiveConfig } from "./types";

/**
 * 形状校验：只认完整的路由图；半成品/空对象视为无效 → 回源 D1。
 *
 * @param value - Unknown parsed JSON value.
 * @returns `true` if `value` is a valid {@link LiveConfig} object.
 */
export function isLiveConfig(value: unknown): value is LiveConfig {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    !!o.campaign &&
    typeof o.campaign === "object" &&
    !!o.campaignConfig &&
    typeof o.campaignConfig === "object" &&
    Array.isArray(o.flows) &&
    !!o.runtimeSettings &&
    typeof o.runtimeSettings === "object" &&
    !!o.sourceAliases &&
    typeof o.sourceAliases === "object"
  );
}

/**
 * Type guard for {@link LandingHtmlValue} payloads.
 *
 * @param value - Unknown parsed JSON value.
 * @returns `true` if `value` has a boolean `available` flag and string-or-null `html`.
 */
export function isLandingValue(value: unknown): value is LandingHtmlValue {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return typeof o.available === "boolean" && (typeof o.html === "string" || o.html === null);
}

/**
 * Parses and validates a serialized {@link LiveConfig} JSON string.
 *
 * @param raw - Raw JSON string from KV or cache.
 * @returns Validated {@link LiveConfig}, or `null` if missing or malformed.
 */
export function parseConfig(raw: string | null | undefined): LiveConfig | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isLiveConfig(parsed) ? parsed : null;
}

/**
 * Parses and validates a serialized {@link LandingHtmlValue} JSON string.
 *
 * @param raw - Raw JSON string from KV or cache.
 * @returns Validated {@link LandingHtmlValue}, or `null` if missing or malformed.
 */
export function parseLanding(raw: string | null | undefined): LandingHtmlValue | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isLandingValue(parsed) ? parsed : null;
}

/**
 * TTL 秒数：可经 `CLICK_CONFIG_CACHE_TTL` 覆盖，非法/越界回落默认 300；Flagship 运行时调参优先。
 *
 * @param env - Environment bindings containing `CLICK_CONFIG_CACHE_TTL`.
 * @returns Resolved cache TTL in seconds.
 */
export function liveConfigCacheTtlSeconds(env: Pick<Env, "CLICK_CONFIG_CACHE_TTL">): number {
  // 内容缓存层（config/landing/容量）唯一 TTL 名：Flagship runtime-tunables 覆盖 env，改值即验证。
  const tuned = getRuntimeTunablesSync()?.configCacheTtlSeconds;
  if (tuned !== undefined) return tuned;
  const raw = Number(env.CLICK_CONFIG_CACHE_TTL);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS);
  return DEFAULT_TTL_SECONDS;
}

/**
 * 版本化内容键（key 含 version/epoch）的写入过期 TTL（秒）。
 * 读侧始终用 `contentKvCacheTtlSeconds(env)`（未显式配置时默认 3600s）作为 `cacheTtl`，
 * 写侧过期必须不短于它——否则「读侧按 24h 缓存、写侧 5 分钟就过期」，低流量 colo 仍会回中心 KV。
 * 只用于版本化键（换版本/代次即换 key，延长旧键过期不增加可见陈旧）；**不得用于无版本键**
 * （`livecfg:v2:latest:<campaignId>` 必须保持基础 config TTL）。同时夹住 KV expirationTtl 平台下限 60s。
 *
 * @param env - Environment bindings with TTL configuration.
 * @returns KV `expirationTtl` in seconds (minimum 60s).
 */
export function contentWriteTtlSeconds(
  env: Pick<Env, "CLICK_CONFIG_CACHE_TTL"> & Partial<Pick<Env, "CLICK_CONFIG_KV_CACHE_TTL_SEC">>,
): number {
  return Math.max(60, liveConfigCacheTtlSeconds(env), contentKvCacheTtlSeconds(env));
}

/**
 * Reads and validates a JSON payload from the named Cache API (`livecfg-v1`).
 *
 * @param url - Synthetic Cache API URL.
 * @param validate - Type guard for the expected payload.
 * @returns Parsed value if cached and valid, otherwise `undefined`.
 */
export async function readApiJson<T>(url: string, validate: (value: unknown) => value is T): Promise<T | undefined> {
  return readCacheJson(url, validate);
}

/**
 * Writes a JSON payload to the named Cache API (`livecfg-v1`).
 *
 * @param url - Synthetic Cache API URL.
 * @param value - Serializable payload to cache.
 * @param ttlSeconds - `max-age` TTL in seconds.
 * @returns Promise that resolves once the write completes.
 */
export async function writeApiJson(url: string, value: unknown, ttlSeconds: number): Promise<void> {
  await writeCacheJson(url, value, ttlSeconds);
}
