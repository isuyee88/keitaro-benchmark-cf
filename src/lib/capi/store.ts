/**
 * D1 persistence and query helpers for CAPI conversion dispatch and audit logs.
 *
 * @module lib/capi/store
 */

import type { D1Database } from "@cloudflare/workers-types";

import { queryAll } from "../../infra/db";
import { batchInsertAdminLogs } from "../admin-logs";
import { saveCapiPlatformCursor } from "./runtime-config";
import { formatFbc, sanitizeSubIds } from "./payloads";
import type { CapiConversionEventInput, CapiStore } from "./types";

const CONVERTED_STATUSES = ["approved", "sale", "lead", "registration", "deposit"] as const;
const CONVERTED_STATUS_IN = `IN (${CONVERTED_STATUSES.map(() => "?").join(",")})`;

function safeJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeCurrency(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(trimmed) ? trimmed : null;
}

/** Resolves a matching `(value, currency)` pair so `revenue_account` is never paired with the wrong currency. */
export function resolveCapiMoney(
  row: {
    revenue: number | null;
    currency: string | null;
    revenue_account: number | null;
    account_currency: string | null;
  },
  fallbackCurrency = "USD",
): { value: number; currency: string } {
  const acctCur = normalizeCurrency(row.account_currency);
  if (row.revenue_account != null && Number.isFinite(row.revenue_account) && acctCur) {
    return { value: row.revenue_account, currency: acctCur };
  }
  const rowCur = normalizeCurrency(row.currency);
  if (row.revenue != null && Number.isFinite(row.revenue) && rowCur) {
    return { value: row.revenue, currency: rowCur };
  }
  const rawValue = row.revenue_account ?? row.revenue;
  return {
    value: rawValue != null && Number.isFinite(rawValue) ? rawValue : 0,
    currency: acctCur ?? rowCur ?? normalizeCurrency(fallbackCurrency) ?? "USD",
  };
}

/** Creates the production D1-backed `CapiStore` for loading conversions, logging attempts, and advancing cursors. */
export function createD1CapiStore(db: D1Database, conversionIds?: string[]): CapiStore {
  return {
    loadConversions: (sinceIso, limit, sinceConversionId) =>
      loadConversionsForDispatch(db, sinceIso, limit, conversionIds, sinceConversionId),
    log: async (entry) => {
      await batchInsertAdminLogs(db, [
        {
          category: "capi",
          action: "outbound_event",
          method: "POST",
          status: entry.status ?? undefined,
          error: entry.error,
          latencyMs: entry.latencyMs,
          metadata: JSON.stringify({
            platform: "capi",
            attempts: entry.attempts,
            eventIds: entry.eventIds.slice(0, 25),
          }),
        },
      ]);
    },
    advanceCursor: async (platform, createdAt, conversionId) => {
      await saveCapiPlatformCursor(db, platform, createdAt, conversionId);
    },
  };
}

interface DispatchConversionRow {
  conversion_id: string;
  click_id: string;
  campaign_id: string | null;
  offer_id: string | null;
  source_id: string | null;
  status: string | null;
  revenue: number | null;
  currency: string | null;
  revenue_account: number | null;
  account_currency: string | null;
  created_at: string;
  captured_at: string | null;
  network_json: string | null;
  client_json: string | null;
  dimensions_json: string | null;
  sub_ids_json: string | null;
}

function mapDispatchConversionRow(row: DispatchConversionRow): CapiConversionEventInput {
  const net = safeJsonObject(row.network_json);
  const client = safeJsonObject(row.client_json);
  const dims = safeJsonObject(row.dimensions_json);
  const fbclid = strOrNull(client.fbclid);
  const fbc = strOrNull(client.fbc) ?? (fbclid ? formatFbc(fbclid, row.captured_at ?? row.created_at) : null);
  const eventSourceUrl =
    strOrNull(client.eventSourceUrl) ?? strOrNull(client.event_source_url) ?? strOrNull(dims.referrer);
  let parsedSubIds: Record<string, string | number> = {};
  if (row.sub_ids_json) {
    try {
      parsedSubIds = sanitizeSubIds(JSON.parse(row.sub_ids_json));
    } catch {
      parsedSubIds = {};
    }
  }
  const money = resolveCapiMoney(row);
  return {
    conversionId: row.conversion_id,
    clickId: row.click_id,
    campaignId: row.campaign_id,
    offerId: row.offer_id,
    sourceId: row.source_id,
    status: row.status,
    revenue: money.value,
    currency: money.currency,
    createdAt: row.created_at,
    subIds: parsedSubIds,
    clientIp: strOrNull(net.ip),
    clientUserAgent: strOrNull(client.userAgent) ?? strOrNull(client.user_agent),
    eventSourceUrl,
    fbclid,
    fbc,
    fbp: strOrNull(client.fbp),
    ttclid: strOrNull(client.ttclid),
    rdtCid: strOrNull(client.rdtCid) ?? strOrNull(client.rdt_cid),
    externalId: strOrNull(client.externalId) ?? strOrNull(client.external_id),
  };
}

/** Loads converted records after `(sinceIso, sinceConversionId)` joined with click context for CAPI dispatch. */
export async function loadConversionsForDispatch(
  db: D1Database,
  sinceIso: string,
  limit: number,
  conversionIds?: string[],
  sinceConversionId?: string | null,
): Promise<CapiConversionEventInput[]> {
  const scope = conversionIds !== undefined && conversionIds.length > 0 ? conversionIds.slice(0, 200) : null;
  const cursorClause = sinceConversionId
    ? "(c.created_at > ? OR (c.created_at = ? AND c.conversion_id > ?))"
    : "c.created_at > ?";
  const cursorParams = sinceConversionId ? [sinceIso, sinceIso, sinceConversionId] : [sinceIso];
  const sql = `
    SELECT c.conversion_id, c.click_id, c.campaign_id, c.offer_id, c.source_id, c.status,
           c.revenue, c.currency, c.revenue_account, c.account_currency,
           c.created_at, ctx.captured_at, ctx.network_json, ctx.client_json, ctx.dimensions_json, ctx.sub_ids_json
      FROM conversions c
      LEFT JOIN conversion_click_context ctx
             ON ctx.campaign_id = c.campaign_id AND ctx.click_id = c.click_id
     WHERE (c.status ${CONVERTED_STATUS_IN} OR c.conversion_type ${CONVERTED_STATUS_IN})
       AND ${cursorClause}
       ${scope ? "AND c.conversion_id IN (SELECT value FROM json_each(?))" : ""}
     ORDER BY c.created_at ASC, c.conversion_id ASC
     LIMIT ?`;
  const params: unknown[] = scope
    ? [...CONVERTED_STATUSES, ...CONVERTED_STATUSES, ...cursorParams, JSON.stringify(scope), limit]
    : [...CONVERTED_STATUSES, ...CONVERTED_STATUSES, ...cursorParams, limit];
  const rows = await queryAll<DispatchConversionRow>(db, sql, params);
  return rows.map(mapDispatchConversionRow);
}

/** Fetches the most recent CAPI outbound audit logs from `admin_logs` (`category = 'capi'`). */
export async function recentCapiLogs(
  db: D1Database,
  limit = 10,
): Promise<
  Array<{
    id: number;
    created_at: string;
    status: number | null;
    error: string | null;
    latency_ms: number | null;
    metadata: string | null;
  }>
> {
  return queryAll<{
    id: number;
    created_at: string;
    status: number | null;
    error: string | null;
    latency_ms: number | null;
    metadata: string | null;
  }>(
    db,
    `SELECT id, created_at, status, error, latency_ms, metadata
         FROM admin_logs
        WHERE category = 'capi'
        ORDER BY id DESC
        LIMIT ?`,
    [Math.min(Math.max(Math.floor(limit), 1), 50)],
  );
}
