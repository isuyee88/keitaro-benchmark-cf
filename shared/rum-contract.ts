/**
 * @module shared/rum-contract
 * Web Performance RUM beacon payload schema and metric key definitions.
 */
import { z } from "zod";

/** Supported RUM ingestion source kinds. */
export const RUM_SOURCE_KINDS = ["cf_rum", "lp_beacon", "auto"] as const;
/** Union of RUM ingestion source kind strings. */
export type RumSourceKind = (typeof RUM_SOURCE_KINDS)[number];

/** Core Web Vitals and sample count keys tracked in RUM reports. */
export const RUM_METRIC_KEYS = ["ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"] as const;
/** Union of supported RUM metric key strings. */
export type RumMetricKey = (typeof RUM_METRIC_KEYS)[number];

/** Aggregated Web Performance Core Web Vitals for a row, bucket, or summary. */
export interface RumVitalsMetrics {
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
}

const nonNegativeFinite = z.number().finite().min(0);
const nonNegativeInt = z.number().int().min(0);

/**
 * Phase 2 reservation for landing-page beacon ingestion (`POST /api/rum`):
 * supports both same-origin `landing-site` and cross-origin `EMDASH` Workers.
 */
export const LpRumPayloadV1Schema = z.object({
  v: z.literal(1),
  sourceKind: z.literal("lp_beacon"),
  host: z.string().trim().min(1).max(255),
  path: z.string().max(1024),
  clickId: z.string().max(128).optional(),
  campaignId: z.string().max(64).optional(),
  landingId: z.string().max(64).optional(),
  subId1: z.string().max(255).optional(),
  subId2: z.string().max(255).optional(),
  subId3: z.string().max(255).optional(),
  siteKey: z.string().min(1).max(128).optional(),
  dwellMs: nonNegativeFinite.max(86_400_000),
  maxScrollPct: nonNegativeFinite.max(100),
  isHardBounce: z.boolean(),
  isEngaged: z.boolean(),
  ctaClicked: z.boolean(),
  touchCount: nonNegativeInt,
  scrollCount: nonNegativeInt,
  clickCount: nonNegativeInt,
  ttfbMs: nonNegativeFinite.optional(),
  lcpMs: nonNegativeFinite.optional(),
  cls: nonNegativeFinite.optional(),
  inpMs: nonNegativeFinite.optional(),
  fcpMs: nonNegativeFinite.optional(),
});

/** Inferred Version 1 landing page RUM beacon payload. */
export type LpRumPayloadV1 = z.infer<typeof LpRumPayloadV1Schema>;
