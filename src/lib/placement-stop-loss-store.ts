/**
 * placement-stop-loss-store.ts —— #1554 媒体位统计、动态止损规则与审计日志的 D1 读写层。
 */
import { executeSql, queryAll, queryOne, type DbLike } from "../infra/db";
import type { AdPlatform } from "./ad-platform-client";

const LEGACY_DB_PLATFORMS = new Set<string>(["", "taboola", "outbrain", "meta", "custom"]);

function toLegacyDbPlatform(platform: AdPlatform): string {
  return LEGACY_DB_PLATFORMS.has(platform) ? platform : "custom";
}

export type RuleMode = "dry_run" | "semi_auto" | "auto";
export type RuleTier = "L1" | "L2" | "L3";

export interface PlacementStatRow {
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
  conversions: number;
  spend: number;
  revenue: number;
  avgPayout: number;
  status: "active" | "alerted" | "bid_lowered" | "blocked";
  lastRuleTier: RuleTier | null;
  lastTriggeredAt: number | null;
  createdAt?: string;
  updatedAt: string;
}

export interface DerivedPlacementMetrics {
  avgDwellMs: number;
  interactiveRate: number;
  scrollOffer1Rate: number;
  avgMaxScrollPct: number;
  zoomRate: number;
  lpCtr: number;
  roi: number;
}

export interface PlacementStopLossRule {
  campaignId: string;
  enabled: boolean;
  mode: RuleMode;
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
  l3MinAgeHours?: number;
  cooldownMs: number;
  platform: AdPlatform;
}

export const DEFAULT_PLACEMENT_RULE: PlacementStopLossRule = {
  campaignId: "*",
  enabled: true,
  mode: "dry_run",
  l1MinClicks: 60,
  l1MaxAvgDwellMs: 3000,
  l1MinInteractiveRate: 0.15,
  l1RequireZeroLpCtr: true,
  l2MinClicks: 120,
  l2MinScrollRate: 0.2,
  l2LpCtrRatioBelowAvg: 0.4,
  l2Action: "lower_bid",
  l3PayoutMultiplier: 1.5,
  l3DefaultPayout: 30,
  l3MinAgeHours: 0,
  cooldownMs: 6 * 3_600_000,
  platform: "",
};

const num = (v: unknown, fallback = 0): number => (v === null || v === undefined ? fallback : Number(v));

export function derivePlacementMetrics(stat: PlacementStatRow): DerivedPlacementMetrics {
  const denom = Math.max(0, stat.uniqueClicks || stat.clicks);
  const avgDwellMs = denom > 0 ? Math.round(stat.totalActiveDwellMs / denom) : 0;
  const interactiveRate = denom > 0 ? Math.round((stat.interactiveVisitors / denom) * 10_000) / 10_000 : 0;
  const scrollOffer1Rate = denom > 0 ? Math.round((stat.scrollToOffer1Count / denom) * 10_000) / 10_000 : 0;
  const avgMaxScrollPct = denom > 0 ? Math.round(((stat.totalMaxScrollPct ?? 0) / denom) * 10) / 10 : 0;
  const zoomRate = denom > 0 ? Math.round(((stat.zoomVisitors ?? 0) / denom) * 10_000) / 10_000 : 0;
  const lpCtr = denom > 0 ? Math.round((stat.lpClicks / denom) * 10_000) / 10_000 : 0;
  const roi = stat.spend > 0 ? Math.round(((stat.revenue - stat.spend) / stat.spend) * 1000) / 10 : 0;
  return { avgDwellMs, interactiveRate, scrollOffer1Rate, avgMaxScrollPct, zoomRate, lpCtr, roi };
}

export function mapRuleRow(r: Record<string, unknown>): PlacementStopLossRule {
  return {
    campaignId: String(r.campaign_id),
    enabled: num(r.enabled) === 1,
    mode: (r.mode as RuleMode) ?? "dry_run",
    l1MinClicks: num(r.l1_min_clicks, 60),
    l1MaxAvgDwellMs: num(r.l1_max_avg_dwell_ms, 3000),
    l1MinInteractiveRate: num(r.l1_min_interactive_rate, 0.15),
    l1RequireZeroLpCtr: num(r.l1_require_zero_lp_ctr, 1) === 1,
    l2MinClicks: num(r.l2_min_clicks, 120),
    l2MinScrollRate: num(r.l2_min_scroll_rate, 0.2),
    l2LpCtrRatioBelowAvg: num(r.l2_lp_ctr_ratio_below_avg, 0.4),
    l2Action: r.l2_action === "blacklist" ? "blacklist" : "lower_bid",
    l3PayoutMultiplier: num(r.l3_payout_multiplier, 1.5),
    l3DefaultPayout: num(r.l3_default_payout, 30),
    l3MinAgeHours: num(r.l3_min_age_hours, 0),
    cooldownMs: num(r.cooldown_ms, 6 * 3_600_000),
    platform: String(r.platform_ext ?? r.platform ?? "") as AdPlatform,
  };
}

export function mapStatRow(r: Record<string, unknown>): PlacementStatRow {
  const rawTier = r.last_rule_tier;
  const rawTriggered = r.last_triggered_at;
  return {
    campaignId: String(r.campaign_id),
    siteId: String(r.site_id),
    sourceId: String(r.source_id ?? ""),
    clicks: num(r.clicks),
    uniqueClicks: num(r.unique_clicks),
    interactiveVisitors: num(r.interactive_visitors),
    totalActiveDwellMs: num(r.total_active_dwell_ms),
    scrollToOffer1Count: num(r.scroll_to_offer1_count),
    lpClicks: num(r.lp_clicks),
    totalMaxScrollPct: num(r.total_max_scroll_pct),
    zoomVisitors: num(r.zoom_visitors),
    totalZoomEvents: num(r.total_zoom_events),
    conversions: num(r.conversions),
    spend: num(r.spend),
    revenue: num(r.revenue),
    avgPayout: num(r.avg_payout),
    status: (r.status as PlacementStatRow["status"]) ?? "active",
    lastRuleTier: rawTier ? (String(rawTier) as RuleTier) : null,
    lastTriggeredAt: rawTriggered !== null && rawTriggered !== undefined ? Number(rawTriggered) : null,
    createdAt: r.created_at ? String(r.created_at) : undefined,
    updatedAt: String(r.updated_at ?? ""),
  };
}

export async function listPlacementRules(db: DbLike): Promise<PlacementStopLossRule[]> {
  const rows = await queryAll<Record<string, unknown>>(
    db,
    "SELECT * FROM placement_stop_loss_rules ORDER BY campaign_id ASC",
  );
  return rows.map(mapRuleRow);
}

/** 一次查表预加载全部止损规则并构造 O(1) 解析器，避免评估循环内 N+1 查库（#1746 E-10）。 */
export async function loadEffectivePlacementRuleResolver(
  db: DbLike,
): Promise<(campaignId: string) => PlacementStopLossRule> {
  const rules = await listPlacementRules(db);
  const byCampaign = new Map<string, PlacementStopLossRule>();
  for (const rule of rules) byCampaign.set(rule.campaignId, rule);
  const globalRule = byCampaign.get("*");
  return (campaignId: string): PlacementStopLossRule => {
    const specific = byCampaign.get(campaignId);
    if (specific) return specific;
    if (globalRule) return { ...globalRule, campaignId };
    return { ...DEFAULT_PLACEMENT_RULE, campaignId };
  };
}

export async function getEffectivePlacementRule(db: DbLike, campaignId: string): Promise<PlacementStopLossRule> {
  const specific = await queryOne<Record<string, unknown>>(
    db,
    "SELECT * FROM placement_stop_loss_rules WHERE campaign_id = ?",
    [campaignId],
  );
  if (specific) return mapRuleRow(specific);
  const globalRow = await queryOne<Record<string, unknown>>(
    db,
    "SELECT * FROM placement_stop_loss_rules WHERE campaign_id = '*'",
  );
  if (globalRow) return { ...mapRuleRow(globalRow), campaignId };
  return { ...DEFAULT_PLACEMENT_RULE, campaignId };
}

export async function upsertPlacementRule(db: DbLike, rule: PlacementStopLossRule): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO placement_stop_loss_rules (
      campaign_id, enabled, mode,
      l1_min_clicks, l1_max_avg_dwell_ms, l1_min_interactive_rate, l1_require_zero_lp_ctr,
      l2_min_clicks, l2_min_scroll_rate, l2_lp_ctr_ratio_below_avg, l2_action,
      l3_payout_multiplier, l3_default_payout, l3_min_age_hours, cooldown_ms, platform, platform_ext, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(campaign_id) DO UPDATE SET
      enabled = excluded.enabled,
      mode = excluded.mode,
      l1_min_clicks = excluded.l1_min_clicks,
      l1_max_avg_dwell_ms = excluded.l1_max_avg_dwell_ms,
      l1_min_interactive_rate = excluded.l1_min_interactive_rate,
      l1_require_zero_lp_ctr = excluded.l1_require_zero_lp_ctr,
      l2_min_clicks = excluded.l2_min_clicks,
      l2_min_scroll_rate = excluded.l2_min_scroll_rate,
      l2_lp_ctr_ratio_below_avg = excluded.l2_lp_ctr_ratio_below_avg,
      l2_action = excluded.l2_action,
      l3_payout_multiplier = excluded.l3_payout_multiplier,
      l3_default_payout = excluded.l3_default_payout,
      l3_min_age_hours = excluded.l3_min_age_hours,
      cooldown_ms = excluded.cooldown_ms,
      platform = excluded.platform,
      platform_ext = excluded.platform_ext,
      updated_at = excluded.updated_at`,
    [
      rule.campaignId,
      rule.enabled ? 1 : 0,
      rule.mode,
      rule.l1MinClicks,
      rule.l1MaxAvgDwellMs,
      rule.l1MinInteractiveRate,
      rule.l1RequireZeroLpCtr ? 1 : 0,
      rule.l2MinClicks,
      rule.l2MinScrollRate,
      rule.l2LpCtrRatioBelowAvg,
      rule.l2Action,
      rule.l3PayoutMultiplier,
      rule.l3DefaultPayout,
      rule.l3MinAgeHours ?? 0,
      rule.cooldownMs,
      toLegacyDbPlatform(rule.platform),
      rule.platform,
    ],
  );
}

export async function listPlacementStats(
  db: DbLike,
  opts: { campaignId?: string; status?: string; limit?: number } = {},
): Promise<Array<PlacementStatRow & DerivedPlacementMetrics>> {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.campaignId) {
    where.push("campaign_id = ?");
    params.push(opts.campaignId);
  }
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  params.push(limit);
  const rows = await queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM placement_stats ${whereSql} ORDER BY spend DESC, clicks DESC LIMIT ?`,
    params,
  );
  return rows.map((r) => {
    const stat = mapStatRow(r);
    return { ...stat, ...derivePlacementMetrics(stat) };
  });
}

export async function listPlacementAuditLogs(
  db: DbLike,
  opts: { campaignId?: string; siteId?: string; limit?: number } = {},
): Promise<Array<Record<string, unknown>>> {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.campaignId) {
    where.push("campaign_id = ?");
    params.push(opts.campaignId);
  }
  if (opts.siteId) {
    where.push("site_id = ?");
    params.push(opts.siteId);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  params.push(limit);
  return queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM placement_rule_audit_logs ${whereSql} ORDER BY created_at DESC LIMIT ?`,
    params,
  );
}

export async function unblockPlacement(
  db: DbLike,
  input: { campaignId: string; siteId: string; reason?: string },
): Promise<boolean> {
  const existing = await queryOne<Record<string, unknown>>(
    db,
    "SELECT status, last_rule_tier, clicks, conversions, spend, revenue FROM placement_stats WHERE campaign_id = ? AND site_id = ?",
    [input.campaignId, input.siteId],
  );
  if (!existing) return false;
  await executeSql(
    db,
    `UPDATE placement_stats
     SET status = 'active', last_rule_tier = NULL, last_triggered_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE campaign_id = ? AND site_id = ?`,
    [input.campaignId, input.siteId],
  );
  const rawTier = String(existing.last_rule_tier ?? "L3");
  const tier = rawTier === "L1" || rawTier === "L2" || rawTier === "L3" ? rawTier : "L3";
  await executeSql(
    db,
    `INSERT INTO placement_rule_audit_logs (
      id, campaign_id, site_id, tier, action, mode, reason, metrics_json, proposal_id, platform_status
    ) VALUES (?, ?, ?, ?, 'unblock', 'semi_auto', ?, ?, NULL, 'manual_unblock')`,
    [
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `unblock-${Date.now()}`,
      input.campaignId,
      input.siteId,
      tier,
      input.reason || "manual unblock",
      JSON.stringify({
        previousStatus: String(existing.status ?? "unknown"),
        clicks: num(existing.clicks),
        conversions: num(existing.conversions),
        spend: num(existing.spend),
        revenue: num(existing.revenue),
      }),
    ],
  );
  return true;
}
