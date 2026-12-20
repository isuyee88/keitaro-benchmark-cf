/**
 * Shared types for the inbound `/api/postback` route pipeline.
 *
 * @module routes/postback/types
 */

import type { parseMoneyOptional } from "../../lib/conversion-input";
import type { AdminLogEntry } from "../../lib/admin-logs";
import type { normalizePostbackStatus } from "../../lib/postback-status";
import type { loadRuntimeSettings } from "../../lib/runtime-settings";

/** Runtime settings snapshot returned by `loadRuntimeSettings`. */
export type PostbackRuntimeSettings = Awaited<ReturnType<typeof loadRuntimeSettings>>;

/** Parsed optional money input returned by `parseMoneyOptional`. */
export type MoneyInput = ReturnType<typeof parseMoneyOptional>;

/** Normalized inbound postback payload aligned with `conversions` table columns. */
export interface PostbackBody {
  clickId?: string;
  conversionId?: string;
  hasExplicitEmptyTid?: boolean;
  revenue?: number | string;
  payout?: number | string;
  cost?: number | string;
  currency?: string;
  isUnique?: boolean;
  status?: string;
  conversionType?: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  campaignId?: string;
  createdAt?: string;
}

/** Existing conversion money/currency snapshot used to preserve omitted fields on update. */
export interface ExistingConversionMoneyRow {
  revenue: number | null;
  payout: number | null;
  cost: number | null;
  currency: string | null;
  account_currency: string | null;
  revenue_account: number | null;
  payout_account: number | null;
}

/** Entity attribution reference attached to inbound postback audit logs. */
export interface PostbackEntityRef {
  entityType?: string;
  entityId?: string;
}

/** Audit logging and HTTP response helpers bound to an inbound postback request. */
export interface PostbackResponders {
  recordInboundLog: (
    entry: Omit<AdminLogEntry, "category" | "method" | "url"> & { metadataObj?: Record<string, unknown> },
  ) => Promise<void>;
  rejectWith200: (
    logicalStatus: number,
    error: string,
    message: string,
    extraMeta?: Record<string, unknown>,
    entity?: PostbackEntityRef,
  ) => Promise<Response>;
  failServer: (
    httpStatus: 502 | 503,
    error: string,
    extraMeta?: Record<string, unknown>,
    entity?: PostbackEntityRef,
  ) => Promise<Response>;
}

/** Normalized status object passed from input parsing into downstream stages. */
export type PostbackNormalizedStatus =
  | Extract<ReturnType<typeof normalizePostbackStatus>, { ok: true }>
  | {
      ok: true;
      status: string | undefined;
      statusRaw: string | undefined;
      recognized: boolean;
    };

/** Validated and normalized inbound postback input fields. */
export interface ParsedPostbackInput {
  body: PostbackBody;
  normalizedStatus: PostbackNormalizedStatus;
  createdAt: string | undefined;
  revenueInput: MoneyInput;
  payoutInput: MoneyInput;
  costInput: MoneyInput;
  revenue: number;
  payout: number;
  cost: number;
  explicitCurrency: string | null;
  defaultCurrency: string;
  currency: string;
  isUniquePresent: boolean;
  isUnique: boolean;
}
