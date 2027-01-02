/**
 * @module web/src/lib/placements-api
 * Typed client for /api/admin/placements/* telemetry & L1/L2/L3 stop-loss endpoints.
 */
import type { AdPlatform } from "../../../shared/ad-platforms";
import { apiFetch } from "./api";

export type PlacementRuleMode = "dry_run" | "semi_auto" | "auto";
export type PlacementRuleTier = "L1" | "L2" | "L3";

export interface PlacementStatItem {
  campaignId: string;
  siteId: string;
  sourceId: string;
  clicks: number;
  uniqueClicks: number;
  interactiveVisitors: number;
  totalActiveDwellMs: number;
  scrollToOffer1Count: number;
  lpClicks: number;
  totalMaxScrollPct?: number;
  zoomVisitors?: number;
  totalZoomEvents?: number;
  avgMaxScrollPct?: number;
  zoomRate?: number;
  /** #1955 Phase 5: verified micro-engaged visitor count (dwell >= 15s, scroll >= 40%, isTrusted). */
  engagedVisitors?: number;
  /** #1955 Phase 5: Pay-Per-Call tel: click intents (`call_intent`). */
  callIntents?: number;
  /** #1955 Phase 5: qualified Pay-Per-Call conversions (`call_qualified`). */
  qualifiedCalls?: number;
  conversions: number;
  spend: number;
  revenue: number;
  avgPayout: number;
  status: "active" | "alerted" | "bid_lowered" | "blocked";
  lastRuleTier: PlacementRuleTier | null;
  updatedAt: string;
}

export interface PlacementEvaluationMatch {
  campaignId: string;
  siteId: string;
  tier: PlacementRuleTier;
  action: "blacklist" | "lower_bid";
  reason: string;
  metrics: {
    avgDwellMs: number;
    interactiveRate: number;
    scrollOffer1Rate: number;
    lpCtr: number;
    clicks: number;
    conversions: number;
    spend: number;
    revenue: number;
    baselineLpCtr: number;
  };
}

export interface PlacementStopLossRule {
  campaignId: string;
  enabled: boolean;
  mode: PlacementRuleMode;
  l1MinClicks: number;
  l1MaxAvgDwellMs: number;
  l1MinInteractiveRate: number;
  l1RequireZeroLpCtr: boolean;
  l2MinClicks: number;
  l2MinScrollRate: number;
  l2LpCtrRatioBelowAvg: number;
  l2Action: "lower_bid" | "blacklist";
  l3PayoutMultiplier: number;
  l3DefaultPayout: number;
  cooldownMs: number;
  platform: AdPlatform;
}

export function fetchPlacementStats(params?: { campaignId?: string; status?: string; limit?: number }) {
  const sp = new URLSearchParams();
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.status) sp.set("status", params.status);
  if (params?.limit) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return apiFetch<{ ok: true; items: PlacementStatItem[] }>(`/api/admin/placements/stats${qs ? `?${qs}` : ""}`);
}

export function fetchPlacementRules() {
  return apiFetch<{ ok: true; defaults: PlacementStopLossRule; items: PlacementStopLossRule[] }>(
    "/api/admin/placements/rules",
  );
}

export function savePlacementRule(campaignId: string, rule: Omit<PlacementStopLossRule, "campaignId">) {
  return apiFetch<{ ok: true; rule: PlacementStopLossRule }>(
    `/api/admin/placements/rules/${encodeURIComponent(campaignId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rule),
    },
  );
}

export function evaluatePlacements(opts?: { campaignId?: string; persist?: boolean }) {
  if (opts?.persist !== true) {
    const sp = new URLSearchParams();
    if (opts?.campaignId) sp.set("campaignId", opts.campaignId);
    const qs = sp.toString();
    return apiFetch<{
      ok: true;
      dryRunMode: boolean;
      evaluated?: number;
      matches?: PlacementEvaluationMatch[];
    }>(`/api/admin/placements/evaluate${qs ? `?${qs}` : ""}`);
  }
  return apiFetch<{
    ok: true;
    dryRunMode: boolean;
    evaluated?: number;
    matches?: PlacementEvaluationMatch[];
  }>("/api/admin/placements/evaluate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
}

export function unblockPlacementApi(payload: { campaignId: string; siteId: string; reason?: string }) {
  return apiFetch<{ ok: true; campaignId: string; siteId: string; status: string }>("/api/admin/placements/unblock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

/** Deduplicate and format flagged site IDs as newline-separated list for traffic-source exclusion paste. */
export function formatSiteIdsForExclusion(siteIds: readonly string[]): string {
  const unique = Array.from(new Set(siteIds.map((s) => s.trim()).filter((s) => s && s !== "unknown")));
  return unique.join("\n");
}
