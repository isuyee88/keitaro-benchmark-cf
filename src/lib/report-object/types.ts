/**
 * @module report-object/types
 * Shared constants, error classes, and TypeScript interfaces for object-scoped
 * workbench reports and multi-dimension trend queries.
 */

import type { RumVitalsMetrics } from "../../../shared/rum-contract";
import type { WorkbenchEntityName } from "../entities";
import type { Dim } from "../report";

/** Page size for paginated Analytics Engine group and dimension queries. */
export const PAGE_SIZE = 2000;

/** Maximum number of groups allowed before aborting with {@link ReportGroupLimitError}. */
export const MAX_GROUPS = 20000;

/** Error message returned when an object report exceeds {@link MAX_GROUPS}. */
export const GROUP_LIMIT_MESSAGE = "report exceeds 20000 groups; narrow the date range or filters";

/**
 * Error thrown when an Analytics Engine report query exceeds {@link MAX_GROUPS} groups.
 */
export class ReportGroupLimitError extends Error {
  constructor() {
    super(GROUP_LIMIT_MESSAGE);
  }
}

/** Maximum number of matching workbench entity IDs allowed per read. */
export const WORKBENCH_LIMIT = 20_000;

/**
 * Error thrown when a workbench entity filter matches more than {@link WORKBENCH_LIMIT} entities.
 */
export class WorkbenchEntityLimitError extends Error {}

/** Normalized UTC ISO-8601 time window `[since, until)` for workbench metric queries. */
export interface WorkbenchWindow {
  /** Inclusive lower bound in ISO-8601 UTC format. */
  since: string;
  /** Optional exclusive upper bound in ISO-8601 UTC format. */
  until?: string;
}

/** Mapping from non-network workbench entity types to their click/conversion dimension key. */
export const WORKBENCH_DIM: Record<Exclude<WorkbenchEntityName, "networks">, Dim> = {
  sources: "sourceId",
  campaigns: "campaignId",
  offers: "offerId",
  landings: "landingId",
};

/**
 * A single `(dimValue, bucket)` row in a dimension trend series, combining
 * click metrics, D1 conversion metrics, derived KPIs, and optional RUM vitals.
 */
export interface TrendDimensionRow extends RumVitalsMetrics {
  /** Dimension value label or ID. */
  dimValue: string;
  /** Formatted time bucket key. */
  bucket: string;
  /** Total clicks in the bucket. */
  clicks: number;
  /** Unique clicks in the bucket. */
  uniques: number;
  /** Total media cost in the bucket. */
  cost: number;
  /** Total approved/counted conversions. */
  conversions: number;
  /** Approved sale conversions. */
  sales: number;
  /** Approved lead conversions. */
  leads: number;
  /** Rejected/trash conversions. */
  rejected: number;
  /** Cost per click. */
  cpc: number;
  /** Total conversion revenue. */
  revenue: number;
  /** Total conversion payout. */
  payout: number;
  /** Net profit (`revenue - cost`). */
  profit: number;
  /** Conversion rate. */
  cr: number;
  /** Earnings per click. */
  epc: number;
  /** Return on investment. */
  roi: number;
  /** Optional average time-to-bounce in milliseconds. */
  ttbAvg?: number;
}

/** Internal click row shape for trend series merging. */
export type TrendClicks = {
  dimValue: string;
  bucket: string;
  clicks: number;
  uniques: number;
  cost: number;
  ttbAvg?: number;
};

/** Internal conversion row shape for trend series merging. */
export type TrendConversions = {
  dimValue: string;
  bucket: string;
  conversions: number;
  sales: number;
  leads: number;
  rejected: number;
  revenue: number;
  payout: number;
};
