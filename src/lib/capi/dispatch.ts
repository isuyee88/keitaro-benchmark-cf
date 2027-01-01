/**
 * Outbound CAPI batch delivery, retry handling, test events, and cron auto-dispatch.
 *
 * @module lib/capi/dispatch
 */

import type { Env } from "../../types";
import {
  CAPI_DEFAULT_DISPATCH_LIMIT,
  CAPI_DEFAULT_WINDOW_HOURS,
  CAPI_MAX_ATTEMPTS,
  CAPI_TIMEOUT_MS,
  capiSecretEnv,
  capiTokenConfigured,
  platformCursor,
  readCapiConfig,
  readCapiCurrency,
} from "./runtime-config";
import { buildPlatformPayload, providerEndpoint } from "./payloads";
import { createD1CapiStore } from "./store";
import { isCapiPlatformPaused, readCapiCircuitBreakerState, recordCapiDispatchOutcome } from "../postback-anomaly";
import { isUnifiedCapiOutboxEnabled } from "../postback-outbox-capi";
import {
  CAPI_PLATFORMS,
  type CapiAttempt,
  type CapiAutoDispatchOptions,
  type CapiConfig,
  type CapiConversionEventInput,
  type CapiPlatform,
  type CapiSecretEnv,
  type CapiStore,
  type DispatchOptions,
  type DispatchSummary,
} from "./types";

function capiTokenOf(env: CapiSecretEnv, platform: CapiPlatform): string {
  if (platform === "facebook") return env.FB_CAPI_ACCESS_TOKEN ?? "";
  if (platform === "google") return env.GOOGLE_CAPI_API_SECRET ?? "";
  if (platform === "reddit") return env.REDDIT_CAPI_ACCESS_TOKEN ?? "";
  return env.TIKTOK_EVENTS_ACCESS_TOKEN ?? "";
}

function isPlatformReady(env: CapiSecretEnv, config: CapiConfig, platform: CapiPlatform): boolean {
  const platformConfig = config[platform];
  return Boolean(platformConfig.enabled && platformConfig.sourceId && capiTokenConfigured(env, platform));
}

function resolveDispatchWindow(config: CapiConfig, platform: CapiPlatform, options: DispatchOptions) {
  const now = options.now?.() ?? Date.now();
  const savedCursor = options.since === undefined ? platformCursor(config, platform) : null;
  const since =
    options.since ?? savedCursor?.createdAt ?? new Date(now - CAPI_DEFAULT_WINDOW_HOURS * 3_600_000).toISOString();
  const sinceConversionId = options.since === undefined ? (savedCursor?.conversionId ?? null) : null;
  const limit = Math.min(Math.max(Math.floor(options.limit ?? CAPI_DEFAULT_DISPATCH_LIMIT), 1), 50);
  return { since, sinceConversionId, limit };
}

function newestEventCursor(events: CapiConversionEventInput[]): CapiConversionEventInput {
  return events.reduce((acc, event) => {
    if (event.createdAt > acc.createdAt) return event;
    if (event.createdAt === acc.createdAt && event.conversionId > acc.conversionId) return event;
    return acc;
  }, events[0]);
}

async function sendOnce(
  platform: CapiPlatform,
  url: string,
  token: string,
  payload: unknown,
  fetchImpl: typeof fetch,
): Promise<{ status: number | null; error?: string; latencyMs: number }> {
  const started = performance.now();
  const headers: Record<string, string> = { "content-type": "application/json" };
  let targetUrl = url;
  if (platform === "facebook" || platform === "reddit") headers.authorization = `Bearer ${token}`;
  else if (platform === "google") targetUrl = `${url}&api_secret=${encodeURIComponent(token)}`;
  else headers["Access-Token"] = token;
  try {
    const response = await fetchImpl(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CAPI_TIMEOUT_MS),
    });
    const latencyMs = Math.round(performance.now() - started);
    if (response.ok) return { status: response.status, latencyMs };
    const text = await response.text();
    const message = parseProviderError(text);
    return { status: response.status, error: message, latencyMs };
  } catch (error) {
    const latencyMs = Math.round(performance.now() - started);
    return { status: null, error: error instanceof Error ? error.message : String(error), latencyMs };
  }
}

/** Extracts a concise, token-free error message (max 200 chars) from a platform error response body. */
export function parseProviderError(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string };
      message?: string;
    };
    const message = parsed.error?.message ?? parsed.message;
    if (typeof message === "string" && message.length > 0) return message.slice(0, 200);
  } catch {
    // fall through
  }
  return body.slice(0, 200);
}

/** Returns `true` for transient transport/rate-limit/5xx responses worth retrying with jittered backoff. */
export function isRetryableCapiStatus(status: number | null): boolean {
  return status === null || status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Returns `true` for permanent payload 4xx rejections (excludes auth 401/403 and retryable 408/425/429). */
export function isPermanentPayloadError(status: number | null): boolean {
  return status === 400 || status === 404 || status === 422;
}

/** Sends a single CAPI event batch to `platform` with bounded Full Jitter retries on 408/425/429/5xx/network errors. */
export async function sendCapiBatch(
  platform: CapiPlatform,
  url: string,
  token: string,
  payload: unknown,
  eventIds: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<CapiAttempt> {
  let last: { status: number | null; error?: string; latencyMs: number } = { status: null, latencyMs: 0 };
  let attempts = 0;
  for (let attempt = 1; attempt <= CAPI_MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    last = await sendOnce(platform, url, token, payload, fetchImpl);
    if (!isRetryableCapiStatus(last.status)) break;
    if (attempt < CAPI_MAX_ATTEMPTS) {
      const capMs = Math.min(2_000, 200 * 2 ** (attempt - 1));
      const delayMs = Math.floor(Math.random() * capMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  const ok = last.status !== null && last.status >= 200 && last.status < 300;
  return { platform, status: last.status, error: last.error, latencyMs: last.latencyMs, attempts, eventIds, ok };
}

/**
 * Dispatches pending conversions for `platform` via `store`, logging the attempt and
 * advancing the platform cursor only when delivery succeeds.
 */
export async function runCapiDispatch(
  env: CapiSecretEnv,
  platform: CapiPlatform,
  config: CapiConfig,
  currency: string,
  options: DispatchOptions,
  store: CapiStore,
): Promise<DispatchSummary> {
  if (!isPlatformReady(env, config, platform)) {
    return {
      platform,
      since: null,
      conversions: 0,
      attempted: false,
      sent: 0,
      delivered: false,
      status: null,
      error: "not-configured",
      latencyMs: 0,
    };
  }
  const platformConfig = config[platform];
  const { since, sinceConversionId, limit } = resolveDispatchWindow(config, platform, options);
  const events = await store.loadConversions(since, limit, sinceConversionId);
  if (events.length === 0) {
    return { platform, since, conversions: 0, attempted: false, sent: 0, delivered: false, status: null, latencyMs: 0 };
  }
  const payload = await buildPlatformPayload(
    platform,
    events,
    platformConfig.eventName,
    currency,
    platform === "facebook" || platform === "reddit" ? platformConfig.testEventCode : undefined,
  );
  const secretEnv = capiSecretEnv(env);
  const attempt = await sendCapiBatch(
    platform,
    providerEndpoint(platform, config, secretEnv),
    capiTokenOf(secretEnv, platform),
    payload.raw,
    payload.eventIds,
    options.fetchImpl ?? fetch,
  );
  const shouldIsolate = Boolean(!attempt.ok && options.isolatePermanent4xx && isPermanentPayloadError(attempt.status));
  await store.log({
    status: attempt.status,
    error: shouldIsolate ? `[dead-letter] ${attempt.error ?? "permanent-4xx"}` : attempt.error,
    latencyMs: attempt.latencyMs,
    attempts: attempt.attempts,
    eventIds: attempt.eventIds,
  });
  if (attempt.ok || shouldIsolate) {
    const newest = newestEventCursor(events);
    await store.advanceCursor(platform, newest.createdAt, newest.conversionId);
  }
  return {
    platform,
    since,
    conversions: events.length,
    attempted: true,
    sent: events.length,
    delivered: attempt.ok,
    ...(shouldIsolate ? { deadLetter: true } : {}),
    status: attempt.status,
    error: attempt.error,
    latencyMs: attempt.latencyMs,
  };
}

/** Sends a single synthetic test event (`event_id = "test-<ts>"`) without advancing the platform cursor. */
export async function sendTestEvent(
  env: CapiSecretEnv & Partial<Pick<Env, "DB">>,
  platform: CapiPlatform,
  config: CapiConfig,
  currency: string,
  now: () => number = Date.now,
  fetchImpl: typeof fetch = fetch,
): Promise<CapiAttempt> {
  if (!isPlatformReady(env, config, platform)) {
    return { platform, status: null, error: "not-configured", latencyMs: 0, attempts: 0, eventIds: [], ok: false };
  }
  const platformConfig = config[platform];
  const iso = new Date(now()).toISOString();
  const events: CapiConversionEventInput[] = [
    {
      conversionId: `test-${now()}`,
      clickId: `test-click-${now()}`,
      campaignId: "test",
      offerId: null,
      createdAt: iso,
      revenue: 0,
      status: "approved",
    },
  ];
  const payload = await buildPlatformPayload(platform, events, platformConfig.eventName, currency);
  const token = capiTokenOf(capiSecretEnv(env), platform);
  const url = providerEndpoint(platform, config, capiSecretEnv(env));
  return sendCapiBatch(platform, url, token, payload.raw, payload.eventIds, fetchImpl);
}

/**
 * Cron auto-dispatch entry point: reads CAPI config and runs `runCapiDispatch` for every enabled platform.
 */
export async function runCapiAutoDispatch(env: Env, options: CapiAutoDispatchOptions = {}): Promise<DispatchSummary[]> {
  if (isUnifiedCapiOutboxEnabled(env)) return [];
  const config = await readCapiConfig(env.DB);
  const enabledPlatforms = CAPI_PLATFORMS.filter((platform) => config[platform].enabled);
  if (enabledPlatforms.length === 0) return [];
  const nowMs = options.now?.() ?? Date.now();
  const breakerState = await readCapiCircuitBreakerState(env.DB);
  const currency = await readCapiCurrency(env.DB);
  const store = (options.storeFactory ?? createD1CapiStore)(env.DB);
  const dispatch = options.dispatchImpl ?? runCapiDispatch;
  const summaries: DispatchSummary[] = [];
  for (const platform of enabledPlatforms) {
    if (isCapiPlatformPaused(breakerState, platform, nowMs)) {
      summaries.push({
        platform,
        since: null,
        conversions: 0,
        attempted: false,
        sent: 0,
        delivered: false,
        status: null,
        error: "circuit-breaker-paused",
        latencyMs: 0,
      });
      continue;
    }
    const summary = await dispatch(
      capiSecretEnv(env),
      platform,
      config,
      currency,
      { now: options.now, limit: options.limit, fetchImpl: options.fetchImpl, isolatePermanent4xx: true },
      store,
    );
    if (summary.attempted) {
      await recordCapiDispatchOutcome(env.DB, platform, summary.delivered, summary.error, nowMs).catch(() => undefined);
    }
    summaries.push(summary);
  }
  return summaries;
}
