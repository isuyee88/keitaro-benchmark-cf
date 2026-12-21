/**
 * Postback queue enrichment helper (#1780 DO-RM-2a Slice 2.3e).
 *
 * Merges a validated `PostbackIngestMessageV1` payload with an optional Analytics Engine
 * click lookup row (`PostbackAeLookupRow`) into a single normalized record ready for
 * atomic D1 persistence (conversions + conversion_attribution + conversion_click_context).
 *
 * Strictly zero-`zod` and pure (no D1/KV side effects).
 *
 * @module routes/postback/queue-persist
 */

import type { PostbackIngestMessageV1 } from "../../lib/postback-ingest-message";
import type { PostbackAeLookupRow } from "./queue-consumer";

export interface EnrichedPostbackConversionRecord {
  messageId: string;
  receivedAt: string;
  clickId: string;
  conversionId: string | null;
  status: string;
  payout: number;
  revenue: number;
  currency: string;
  campaignId: string | null;
  offerId: string | null;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  authNetworkId: string | null;
  sourceIp: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  ua: string | null;
  fbc: string | null;
  fbp: string | null;
  ttclid: string | null;
  eventSourceUrl: string | null;
  aeMatched: boolean;
  isRefund: boolean;
}

function firstNonEmpty(...values: Array<string | null | undefined>): string | null {
  for (const val of values) {
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function finiteOrZero(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function finiteOrFallback(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function extractAeContextFields(aeRow: PostbackAeLookupRow | null) {
  if (aeRow === null) {
    return {
      country: null,
      device: null,
      os: null,
      browser: null,
      ua: null,
      fbc: null,
      fbp: null,
      ttclid: null,
      eventSourceUrl: null,
    };
  }
  return {
    country: firstNonEmpty(aeRow.country),
    device: firstNonEmpty(aeRow.device),
    os: firstNonEmpty(aeRow.os),
    browser: firstNonEmpty(aeRow.browser),
    ua: firstNonEmpty(aeRow.ua),
    fbc: firstNonEmpty(aeRow.fbc),
    fbp: firstNonEmpty(aeRow.fbp),
    ttclid: firstNonEmpty(aeRow.ttclid),
    eventSourceUrl: firstNonEmpty(aeRow.event_source_url),
  };
}

function extractAttributionIds(msg: PostbackIngestMessageV1, aeRow: PostbackAeLookupRow | null) {
  const row = aeRow ?? undefined;
  return {
    campaignId: firstNonEmpty(msg.campaignId, row?.campaign_id),
    offerId: firstNonEmpty(msg.offerId, row?.offer_id),
    flowId: firstNonEmpty(msg.flowId, row?.flow_id),
    landingId: firstNonEmpty(msg.landingId, row?.landing_id),
    sourceId: firstNonEmpty(msg.sourceId, row?.source_id),
  };
}

/**
 * Merges queue message fields (higher priority when explicitly supplied) with AE click facts.
 * Preserves negative payout/revenue values for refund/chargeback accounting.
 */
export function buildEnrichedPostbackRecord(
  msg: PostbackIngestMessageV1,
  aeRow: PostbackAeLookupRow | null,
): EnrichedPostbackConversionRecord {
  const payout = finiteOrZero(msg.payout);
  const revenue = finiteOrFallback(msg.revenue, payout);
  const currency = (firstNonEmpty(msg.currency) ?? "USD").toUpperCase().slice(0, 16);
  const rawStatus = firstNonEmpty(msg.status);
  const status = rawStatus === null ? "unknown" : rawStatus.toLowerCase();

  return {
    messageId: msg.messageId,
    receivedAt: msg.receivedAt,
    clickId: msg.clickId,
    conversionId: firstNonEmpty(msg.conversionId),
    status,
    payout,
    revenue,
    currency,
    ...extractAttributionIds(msg, aeRow),
    authNetworkId: firstNonEmpty(msg.authNetworkId),
    sourceIp: firstNonEmpty(msg.sourceIp),
    ...extractAeContextFields(aeRow),
    aeMatched: aeRow !== null,
    isRefund: payout < 0 || revenue < 0,
  };
}
