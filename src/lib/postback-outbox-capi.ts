/**
 * Unified `postback_outbox` adapter for ad-platform CAPI channels (#1746 C2-5).
 *
 * Bridges Meta Conversions API (`fb_capi`), TikTok Events API (`tiktok_events`), and
 * GA4 Measurement Protocol (`ga4_mp`) onto the transactional `postback_outbox` queue:
 * - Atomic enqueue inside the conversion transaction (zero cursor race / zero drift).
 * - Per-event DLQ isolation (`state = 'dead'`) on permanent 400/404/422 without blocking
 *   subsequent conversions on the same channel.
 * - Full Jitter exponential backoff on 408/425/429/5xx/network errors via the shared outbox.
 *
 * @module lib/postback-outbox-capi
 */

import type { D1Database } from "@cloudflare/workers-types";
import type { OutboxChannel } from "../../shared/postback-outbox";
import { executeSql, queryOne } from "../infra/db";
import type { ConversionOutboxRequest, ConversionRecord } from "./conversions";
import type { PostbackResult } from "./postback-outbound";
import type { OutboxRow } from "./postback-outbox";
import { capiSecretEnv, capiTokenConfigured, readCapiConfig, readCapiCurrency } from "./capi/runtime-config";
import { isPermanentPayloadError, isRetryableCapiStatus, sendCapiBatch } from "./capi/dispatch";
import { buildPlatformPayload, formatFbc, providerEndpoint, sanitizeSubIds } from "./capi/payloads";
import { resolveCapiMoney } from "./capi/store";
import {
  CAPI_PLATFORMS,
  type CapiConfig,
  type CapiConversionEventInput,
  type CapiPlatform,
  type CapiSecretEnv,
} from "./capi/types";

const CONVERTED_STATUSES = new Set(["approved", "sale", "lead", "registration", "deposit"]);
const MAX_CAPI_OUTBOX_ATTEMPTS = 8;

const PLATFORM_TO_CHANNEL: Partial<Record<CapiPlatform, Exclude<OutboxChannel, "s2s">>> = {
  facebook: "fb_capi",
  tiktok: "tiktok_events",
  google: "ga4_mp",
};

const CHANNEL_TO_PLATFORM: Record<Exclude<OutboxChannel, "s2s">, CapiPlatform> = {
  fb_capi: "facebook",
  tiktok_events: "tiktok",
  ga4_mp: "google",
};

/** Returns a narrowed `CapiSecretEnv` only when at least one CAPI secret is bound on `env`. */
export function configuredCapiSecretEnv(env: unknown): CapiSecretEnv | undefined {
  if (!env || typeof env !== "object") return undefined;
  const narrowed = capiSecretEnv(env);
  const hasAny = Boolean(
    narrowed.FB_CAPI_ACCESS_TOKEN || narrowed.TIKTOK_EVENTS_ACCESS_TOKEN || narrowed.GOOGLE_CAPI_API_SECRET,
  );
  return hasAny ? narrowed : undefined;
}

/** Returns `true` when `CAPI_USE_UNIFIED_OUTBOX` is enabled (`1`, `true`, or `on`). */
export function isUnifiedCapiOutboxEnabled(env?: { CAPI_USE_UNIFIED_OUTBOX?: string }): boolean {
  const raw = String(env?.CAPI_USE_UNIFIED_OUTBOX ?? "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "on";
}

export function platformToOutboxChannel(platform: CapiPlatform): Exclude<OutboxChannel, "s2s"> | null {
  return PLATFORM_TO_CHANNEL[platform] ?? null;
}

export function outboxChannelToPlatform(channel: string | undefined): CapiPlatform | null {
  if (!channel || channel === "s2s") return null;
  return (CHANNEL_TO_PLATFORM as Record<string, CapiPlatform | undefined>)[channel] ?? null;
}

function capiTokenOf(env: CapiSecretEnv | undefined, platform: CapiPlatform): string {
  if (!env) return "";
  if (platform === "facebook") return env.FB_CAPI_ACCESS_TOKEN ?? "";
  if (platform === "google") return env.GOOGLE_CAPI_API_SECRET ?? "";
  return env.TIKTOK_EVENTS_ACCESS_TOKEN ?? "";
}

function buildBaseCapiEvent(rec: ConversionRecord, fallbackCurrency: string): CapiConversionEventInput {
  const money = resolveCapiMoney(
    {
      revenue: rec.revenue ?? null,
      currency: rec.currency ?? null,
      revenue_account: rec.revenueAccount ?? null,
      account_currency: rec.accountCurrency ?? null,
    },
    fallbackCurrency,
  );
  return {
    conversionId: rec.conversionId,
    clickId: rec.clickId,
    campaignId: rec.campaignId ?? null,
    offerId: rec.offerId ?? null,
    sourceId: rec.sourceId ?? null,
    status: rec.status ?? null,
    revenue: money.value,
    currency: money.currency,
    createdAt: new Date().toISOString(),
  };
}

function isConvertedForCapi(rec: ConversionRecord): boolean {
  const statusKey = (rec.status ?? "").trim().toLowerCase();
  const rawKey = (rec.statusRaw ?? "").trim().toLowerCase();
  return CONVERTED_STATUSES.has(statusKey) || CONVERTED_STATUSES.has(rawKey);
}

/** Builds transactional `postback_outbox` requests for all ready enabled CAPI platforms. */
export function buildCapiOutboxRequests(
  rec: ConversionRecord,
  config: CapiConfig,
  secretEnv: CapiSecretEnv,
  fallbackCurrency = "USD",
): ConversionOutboxRequest[] {
  if (!isConvertedForCapi(rec)) return [];
  const payloadJson = JSON.stringify(buildBaseCapiEvent(rec, fallbackCurrency));
  const entityRef = rec.campaignId ? { entityType: "campaign_id" as const, entityId: rec.campaignId } : {};
  const out: ConversionOutboxRequest[] = [];
  for (const platform of CAPI_PLATFORMS) {
    const channel = platformToOutboxChannel(platform);
    if (!channel) continue;
    const cfg = config[platform];
    if (!cfg.enabled || !cfg.sourceId || !capiTokenConfigured(secretEnv, platform)) continue;
    out.push({
      channel,
      method: "POST",
      url: providerEndpoint(platform, config, secretEnv),
      payloadJson,
      ...entityRef,
    });
  }
  return out;
}

function parseJsonObj(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const v of values) {
    const s = strOrNull(v);
    if (s) return s;
  }
  return null;
}

function parseSubIdsOrKeep(
  existing: Record<string, string | number> | undefined,
  rawJson: string | null,
): Record<string, string | number> | undefined {
  if (existing || !rawJson) return existing;
  try {
    return sanitizeSubIds(JSON.parse(rawJson));
  } catch {
    return {};
  }
}

async function enrichEventWithClickContext(
  db: D1Database,
  event: CapiConversionEventInput,
): Promise<CapiConversionEventInput> {
  if (!event.campaignId || !event.clickId) return event;
  const ctx = await queryOne<{
    captured_at: string | null;
    network_json: string | null;
    client_json: string | null;
    dimensions_json: string | null;
    sub_ids_json: string | null;
  }>(
    db,
    `SELECT captured_at, network_json, client_json, dimensions_json, sub_ids_json
       FROM conversion_click_context WHERE campaign_id = ? AND click_id = ?`,
    [event.campaignId, event.clickId],
  ).catch(() => null);
  if (!ctx) return event;
  const net = parseJsonObj(ctx.network_json);
  const client = parseJsonObj(ctx.client_json);
  const dims = parseJsonObj(ctx.dimensions_json);
  const fbclid = firstNonEmptyString(event.fbclid, client.fbclid);
  const fbc =
    firstNonEmptyString(event.fbc, client.fbc) ??
    (fbclid ? formatFbc(fbclid, ctx.captured_at ?? event.createdAt) : null);
  return {
    ...event,
    subIds: parseSubIdsOrKeep(event.subIds, ctx.sub_ids_json),
    clientIp: firstNonEmptyString(event.clientIp, net.ip),
    clientUserAgent: firstNonEmptyString(event.clientUserAgent, client.userAgent, client.user_agent),
    eventSourceUrl: firstNonEmptyString(
      event.eventSourceUrl,
      client.eventSourceUrl,
      client.event_source_url,
      dims.referrer,
    ),
    fbclid,
    fbc,
    fbp: firstNonEmptyString(event.fbp, client.fbp),
    ttclid: firstNonEmptyString(event.ttclid, client.ttclid),
    externalId: firstNonEmptyString(event.externalId, client.externalId, client.external_id),
  };
}

export interface CapiOutboxDeliveryDeps {
  now: () => number;
  deterministic: boolean;
  baseRetryDelayMs?: number;
  capiEnv?: CapiSecretEnv;
  fetchImpl?: typeof fetch;
}

async function settleCapiRowState(
  db: D1Database,
  row: OutboxRow,
  nextState: "delivered" | "failed" | "pending",
  status: number | null,
  error: string | null,
  nowMs: number,
  deps: CapiOutboxDeliveryDeps,
  delayMs = 0,
): Promise<boolean> {
  const nowIso = new Date(nowMs).toISOString();
  const nextAttemptIso = new Date(nowMs + delayMs).toISOString();
  if (nextState === "delivered") {
    const update = await executeSql(
      db,
      `UPDATE postback_outbox
          SET state = 'delivered', lease_token = NULL, lease_expires_at = NULL,
              last_status = ?, last_error = NULL,
              delivered_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
              updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
      [status, deps.deterministic ? nowIso : null, deps.deterministic ? nowIso : null, row.id, row.lease_token],
    );
    return update.changes === 1;
  }
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
        SET state = ?, lease_token = NULL, lease_expires_at = NULL,
            last_status = ?, last_error = ?,
            available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
            updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
    [
      nextState,
      status,
      error,
      deps.deterministic ? nextAttemptIso : null,
      `+${delayMs / 1000} seconds`,
      deps.deterministic ? nowIso : null,
      row.id,
      row.lease_token,
    ],
  );
  return update.changes === 1;
}

function capiRetryDelayMs(attempts: number, deterministic: boolean, baseDelayMs = 15_000): number {
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs >= 1_000 ? baseDelayMs : 15_000;
  const cap = Math.min(safeBase * 2 ** Math.min(Math.max(attempts - 1, 0), 8), 60 * 60 * 1000);
  if (deterministic) return cap;
  return Math.max(1_000, Math.round(Math.random() * cap));
}

function parseOutboxCapiEvent(raw: string | null | undefined): CapiConversionEventInput | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CapiConversionEventInput>;
    if (typeof parsed.conversionId !== "string" || typeof parsed.clickId !== "string") return null;
    return {
      ...parsed,
      conversionId: parsed.conversionId,
      clickId: parsed.clickId,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function capiFailureDisposition(
  attempt: Awaited<ReturnType<typeof sendCapiBatch>>,
  attempts: number,
  deps: CapiOutboxDeliveryDeps,
) {
  const permanent4xx = isPermanentPayloadError(attempt.status);
  const retryable = !permanent4xx && isRetryableCapiStatus(attempt.status);
  const terminal = permanent4xx || !retryable || attempts >= MAX_CAPI_OUTBOX_ATTEMPTS;
  const nextState: "failed" | "pending" = terminal ? "failed" : "pending";
  const delayMs = terminal ? 0 : capiRetryDelayMs(attempts, deps.deterministic, deps.baseRetryDelayMs);
  const rawErr = attempt.error ?? (attempt.status === null ? "network error" : `HTTP ${attempt.status}`);
  const errMsg = permanent4xx ? `[dead-letter] ${rawErr}` : rawErr;
  const failureReason = permanent4xx
    ? "capi_permanent_4xx_dead_letter"
    : terminal
      ? retryable
        ? "max_attempts"
        : "non_retryable_status"
      : undefined;
  return { terminal, nextState, delayMs, errMsg, failureReason };
}

async function settleCapiAttemptResult(
  db: D1Database,
  row: OutboxRow,
  endpoint: string,
  attempt: Awaited<ReturnType<typeof sendCapiBatch>>,
  deps: CapiOutboxDeliveryDeps,
): Promise<PostbackResult> {
  const finishedAtMs = deps.now();
  const base = {
    url: endpoint,
    method: "POST" as const,
    status: attempt.status ?? undefined,
    latency: attempt.latencyMs,
    attempts: row.attempts,
    entityType: row.entity_type ?? undefined,
    entityId: row.entity_id ?? undefined,
  };
  if (attempt.ok) {
    const updated = await settleCapiRowState(db, row, "delivered", attempt.status, null, finishedAtMs, deps);
    return { ...base, queueState: updated ? "delivered" : "lease_lost", retryable: false, terminal: false };
  }
  const disp = capiFailureDisposition(attempt, row.attempts, deps);
  const updated = await settleCapiRowState(
    db,
    row,
    disp.nextState,
    attempt.status,
    disp.errMsg,
    finishedAtMs,
    deps,
    disp.delayMs,
  );
  return {
    ...base,
    error: disp.errMsg,
    queueState: updated ? (disp.terminal ? "failed" : "deferred") : "lease_lost",
    retryable: updated && !disp.terminal,
    terminal: updated && disp.terminal,
    ...(disp.failureReason
      ? { failureReason: disp.failureReason }
      : { nextAttemptAt: new Date(finishedAtMs + disp.delayMs).toISOString() }),
  };
}

/** Delivers a single CAPI outbox row with per-event DLQ isolation (`dead`) and Full Jitter retries. */
export async function deliverCapiOutboxRow(
  db: D1Database,
  row: OutboxRow,
  deps: CapiOutboxDeliveryDeps,
): Promise<PostbackResult> {
  const platform = outboxChannelToPlatform(row.channel);
  const parsedEvent = parseOutboxCapiEvent(row.payload_json);
  const nowMs = deps.now();
  if (!platform || !parsedEvent) {
    const updated = await settleCapiRowState(
      db,
      row,
      "failed",
      null,
      "[dead-letter] invalid_capi_outbox_payload",
      nowMs,
      deps,
    );
    return {
      url: row.url,
      method: row.method,
      latency: 0,
      attempts: row.attempts,
      error: "invalid_capi_outbox_payload",
      queueState: updated ? "failed" : "lease_lost",
      retryable: false,
      terminal: true,
      failureReason: "invalid_capi_outbox_payload",
    };
  }
  const [config, fallbackCurrency, enriched] = await Promise.all([
    readCapiConfig(db),
    readCapiCurrency(db),
    enrichEventWithClickContext(db, parsedEvent),
  ]);
  const platformConfig = config[platform];
  const token = capiTokenOf(deps.capiEnv, platform);
  if (!platformConfig.enabled || !platformConfig.sourceId || !token) {
    const delayMs = capiRetryDelayMs(row.attempts, deps.deterministic, deps.baseRetryDelayMs);
    const terminal = row.attempts >= MAX_CAPI_OUTBOX_ATTEMPTS;
    const updated = await settleCapiRowState(
      db,
      row,
      terminal ? "failed" : "pending",
      null,
      "capi_not_configured",
      nowMs,
      deps,
      delayMs,
    );
    return {
      url: row.url,
      method: row.method,
      latency: 0,
      attempts: row.attempts,
      error: "capi_not_configured",
      queueState: updated ? (terminal ? "failed" : "deferred") : "lease_lost",
      retryable: updated && !terminal,
      terminal,
    };
  }
  const payload = await buildPlatformPayload(
    platform,
    [enriched],
    platformConfig.eventName,
    fallbackCurrency,
    platform === "facebook" ? platformConfig.testEventCode : undefined,
  );
  const endpoint = providerEndpoint(platform, config, deps.capiEnv ?? {});
  const attempt = await sendCapiBatch(
    platform,
    endpoint,
    token,
    payload.raw,
    payload.eventIds,
    deps.fetchImpl ?? fetch,
  );
  return settleCapiAttemptResult(db, row, endpoint, attempt, deps);
}
