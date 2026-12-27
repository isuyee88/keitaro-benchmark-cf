/**
 * @module shared/offer-sync-filters
 * Single source of truth for universal affiliate Offer discovery filters (EPC, CR%,
 * Payout, Commission Rate, Approval Rate, Countries, Approval Relationship, Keyword)
 * and expert media-buying presets shared by Worker sync APIs and Web discovery UI.
 */
import { z } from "zod";

export const OFFER_SYNC_SORT_KEYS = ["epc", "cr", "payout", "commissionRate", "name"] as const;
export type OfferSyncSortKey = (typeof OFFER_SYNC_SORT_KEYS)[number];

export const offerSyncFiltersSchema = z.object({
  query: z.string().trim().max(240).optional().default(""),
  onlyApproved: z.boolean().optional().default(true),
  minEpc: z.number().min(0).max(100_000).nullable().optional(),
  minCr: z.number().min(0).max(100).nullable().optional(),
  minPayout: z.number().min(0).max(100_000).nullable().optional(),
  minCommissionRate: z.number().min(0).max(100).nullable().optional(),
  minApprovalRate: z.number().min(0).max(100).nullable().optional(),
  countries: z.array(z.string().trim().min(2).max(4)).max(50).optional().default([]),
  sortBy: z.enum(OFFER_SYNC_SORT_KEYS).optional().default("commissionRate"),
  page: z.number().int().min(1).max(200).optional().default(1),
});

export type OfferSyncFilters = z.infer<typeof offerSyncFiltersSchema>;

export interface FilterableOfferCandidate {
  externalOfferId: string;
  name: string;
  payout: number;
  status: "active" | "paused";
  country?: string | null;
  epc?: number | null;
  conversionRate?: number | null;
  approvalRate?: number | null;
  commissionRate?: number | null;
  relationship?: "approved" | "pending" | "not_joined" | "unknown" | null;
  merchantName?: string | null;
  category?: string | null;
}

export interface OfferSyncFilterPreset {
  id: string;
  label: string;
  description: string;
  filters: OfferSyncFilters;
}

export const OFFER_SYNC_FILTER_PRESETS: readonly OfferSyncFilterPreset[] = [
  {
    id: "native_high_epc",
    label: "Native 买量高 EPC 精选",
    description: "已获批 + US + EPC ≥ $1.00 + CR ≥ 1.5% + 核准率 ≥ 95%",
    filters: {
      query: "",
      onlyApproved: true,
      minEpc: 1,
      minCr: 1.5,
      minPayout: null,
      minCommissionRate: null,
      minApprovalRate: 95,
      countries: ["US"],
      sortBy: "epc",
      page: 1,
    },
  },
  {
    id: "high_ticket_dtc",
    label: "高客单 / 高佣金精选（≥ 10%）",
    description: "已获批 + 佣金率 ≥ 10%（按佣金率降序，适配 PartnerBoost 等 Revshare 联盟）",
    filters: {
      query: "",
      onlyApproved: true,
      minEpc: null,
      minCr: null,
      minPayout: null,
      minCommissionRate: 10,
      minApprovalRate: null,
      countries: [],
      sortBy: "commissionRate",
      page: 1,
    },
  },
  {
    id: "all_approved",
    label: "全部已获批（自搜 / Brand ID 精准查）",
    description: "仅过滤未获批项目，支持输入逗号分隔的 Brand ID（如 136976, 107127）直查",
    filters: {
      query: "",
      onlyApproved: true,
      minEpc: null,
      minCr: null,
      minPayout: null,
      minCommissionRate: null,
      minApprovalRate: null,
      countries: [],
      sortBy: "commissionRate",
      page: 1,
    },
  },
];

function extractCountrySet(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  const tokens = raw
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((t) => t.length === 2);
  return new Set(tokens);
}

function meetsMinMetric(value: number | null | undefined, min: number | null | undefined): boolean {
  if (min == null || !Number.isFinite(min) || min <= 0) return true;
  return typeof value === "number" && Number.isFinite(value) && value >= min;
}

function matchesKeyword(item: FilterableOfferCandidate, q: string): boolean {
  if (!q) return true;
  const hay = [item.externalOfferId, item.name, item.merchantName ?? "", item.category ?? ""].join(" ").toLowerCase();
  const tokens = q
    .split(/[,，;\n]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length <= 1) return hay.includes(q);
  return tokens.some((tok) => hay.includes(tok));
}

function matchesCountries(item: FilterableOfferCandidate, wanted: readonly string[]): boolean {
  if (wanted.length === 0) return true;
  const itemCountries = extractCountrySet(item.country);
  if (itemCountries.size === 0) return false;
  return wanted.some((code) => itemCountries.has(code.toUpperCase()));
}

function matchesFilters(item: FilterableOfferCandidate, f: OfferSyncFilters, queryLower: string): boolean {
  if (f.onlyApproved && item.relationship && item.relationship !== "approved" && item.relationship !== "unknown") {
    return false;
  }
  if (!matchesKeyword(item, queryLower)) return false;
  if (!matchesCountries(item, f.countries)) return false;
  if (!meetsMinMetric(item.epc, f.minEpc)) return false;
  if (!meetsMinMetric(item.conversionRate, f.minCr)) return false;
  if (!meetsMinMetric(item.payout, f.minPayout)) return false;
  if (!meetsMinMetric(item.commissionRate, f.minCommissionRate)) return false;
  if (!meetsMinMetric(item.approvalRate, f.minApprovalRate)) return false;
  return true;
}

function sortMetricValue(item: FilterableOfferCandidate, key: OfferSyncSortKey): number {
  if (key === "epc") return item.epc ?? -1;
  if (key === "cr") return item.conversionRate ?? -1;
  if (key === "payout") return item.payout ?? -1;
  if (key === "commissionRate") return item.commissionRate ?? -1;
  return 0;
}

/**
 * Filters and sorts remote affiliate Offer candidates using universal media-buying criteria.
 */
export function filterAndSortExternalOffers<T extends FilterableOfferCandidate>(
  items: readonly T[],
  rawFilters?: Partial<OfferSyncFilters>,
): T[] {
  const parsed = offerSyncFiltersSchema.safeParse(rawFilters ?? {});
  const filters: OfferSyncFilters = parsed.success ? parsed.data : offerSyncFiltersSchema.parse({});
  const queryLower = filters.query.toLowerCase();
  const matched = items.filter((item) => matchesFilters(item, filters, queryLower));

  return [...matched].sort((a, b) => {
    if (filters.sortBy === "name") return a.name.localeCompare(b.name);
    const diff = sortMetricValue(b, filters.sortBy) - sortMetricValue(a, filters.sortBy);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}
