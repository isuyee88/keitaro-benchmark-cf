/**
 * placement-stop-loss.ts —— #1554 三层漏斗自动止损规则引擎（L1 / L2 / L3）。
 *
 * 规则层级（对标 TheOptimizer / Voluum Automizer）：
 * - L1 爬虫与误触极速熔断（纯行为）：有效点击 >= l1MinClicks 且 (平均活跃停留 < l1MaxAvgDwellMs 或交互率 < l1MinInteractiveRate 或 LP CTR = 0%)
 * - L2 低意向媒体位过滤（阅读深度与出站率）：点击 >= l2MinClicks 且 (滚动到达 #1 Offer 比例 < l2MinScrollRate 或 LP CTR 低于全盘均值 l2LpCtrRatioBelowAvg)
 * - L3 最终 ROI 兜底止损（真实佣金产出）：0 转化且 spend >= l3PayoutMultiplier * effectivePayout
 */
import { executeSql, queryAll } from "../infra/db";
import type { Env } from "../types";
import { executePlatformPlacementAction, type PlatformCredentials } from "./ad-platform-client";
import { sendFeishuAlarmCard } from "./feishu-alarm";
import { saveProposal } from "./optimizer-engine";
import {
  DEFAULT_PLACEMENT_RULE,
  derivePlacementMetrics,
  getEffectivePlacementRule,
  listPlacementAuditLogs,
  listPlacementRules,
  listPlacementStats,
  mapStatRow,
  upsertPlacementRule,
  type DerivedPlacementMetrics,
  type PlacementStatRow,
  type PlacementStopLossRule,
  type RuleMode,
  type RuleTier,
} from "./placement-stop-loss-store";

export {
  DEFAULT_PLACEMENT_RULE,
  derivePlacementMetrics,
  getEffectivePlacementRule,
  listPlacementAuditLogs,
  listPlacementRules,
  listPlacementStats,
  upsertPlacementRule,
  type DerivedPlacementMetrics,
  type PlacementStatRow,
  type PlacementStopLossRule,
  type RuleMode,
  type RuleTier,
};
export { unblockPlacement } from "./placement-stop-loss-store";

export interface PlacementEvaluationMatch {
  campaignId: string;
  siteId: string;
  tier: RuleTier;
  action: "blacklist" | "lower_bid";
  reason: string;
  metrics: DerivedPlacementMetrics & {
    clicks: number;
    conversions: number;
    spend: number;
    revenue: number;
    baselineLpCtr: number;
  };
}

/** 按 Campaign 计算全盘均值 LP CTR（作为 L2 相对比较基线）。 */
export function computeCampaignLpCtrBaseline(stats: readonly PlacementStatRow[]): Map<string, number> {
  const sums = new Map<string, { lpClicks: number; denom: number }>();
  for (const s of stats) {
    const cur = sums.get(s.campaignId) ?? { lpClicks: 0, denom: 0 };
    cur.lpClicks += s.lpClicks;
    cur.denom += Math.max(0, s.uniqueClicks || s.clicks);
    sums.set(s.campaignId, cur);
  }
  const out = new Map<string, number>();
  for (const [campaignId, v] of sums.entries()) {
    out.set(campaignId, v.denom > 0 ? v.lpClicks / v.denom : 0);
  }
  return out;
}

function checkL1Fuse(
  stat: PlacementStatRow,
  derived: DerivedPlacementMetrics,
  rule: PlacementStopLossRule,
  inCooldown: boolean,
): string | null {
  if (stat.clicks < rule.l1MinClicks) return null;
  if (inCooldown && stat.lastRuleTier === "L1") return null;
  const reasons: string[] = [];
  if (derived.avgDwellMs < rule.l1MaxAvgDwellMs) {
    reasons.push(`avgDwell=${(derived.avgDwellMs / 1000).toFixed(1)}s < ${(rule.l1MaxAvgDwellMs / 1000).toFixed(1)}s`);
  }
  if (derived.interactiveRate < rule.l1MinInteractiveRate) {
    reasons.push(
      `interactiveRate=${(derived.interactiveRate * 100).toFixed(1)}% < ${(rule.l1MinInteractiveRate * 100).toFixed(1)}%`,
    );
  }
  if (rule.l1RequireZeroLpCtr && derived.lpCtr === 0) {
    reasons.push("lpCtr=0.0%");
  }
  return reasons.length > 0 ? `L1 bot/misclick fuse: ${reasons.join(", ")} (${stat.clicks} clicks)` : null;
}

function checkL2Filter(
  stat: PlacementStatRow,
  derived: DerivedPlacementMetrics,
  baselineLpCtr: number,
  rule: PlacementStopLossRule,
  inCooldown: boolean,
): string | null {
  if (stat.clicks < rule.l2MinClicks) return null;
  if (inCooldown && (stat.lastRuleTier === "L2" || stat.lastRuleTier === "L1")) return null;
  const reasons: string[] = [];
  if (derived.scrollOffer1Rate < rule.l2MinScrollRate) {
    reasons.push(
      `scroll#1=${(derived.scrollOffer1Rate * 100).toFixed(1)}% < ${(rule.l2MinScrollRate * 100).toFixed(1)}%`,
    );
  }
  const threshold = baselineLpCtr * (1 - rule.l2LpCtrRatioBelowAvg);
  if (baselineLpCtr > 0 && derived.lpCtr < threshold) {
    reasons.push(
      `lpCtr=${(derived.lpCtr * 100).toFixed(1)}% < ${(threshold * 100).toFixed(1)}% (avg ${(baselineLpCtr * 100).toFixed(1)}%)`,
    );
  }
  return reasons.length > 0 ? `L2 low-intent filter: ${reasons.join(", ")} (${stat.clicks} clicks)` : null;
}

function checkL3StopLoss(
  stat: PlacementStatRow,
  rule: PlacementStopLossRule,
  inCooldown: boolean,
  nowMs: number,
): string | null {
  if (stat.conversions !== 0) return null;
  if (inCooldown && stat.lastRuleTier === "L3") return null;
  const minAgeHours = rule.l3MinAgeHours ?? 0;
  if (minAgeHours > 0 && stat.createdAt) {
    const createdMs = Date.parse(stat.createdAt);
    if (Number.isFinite(createdMs) && nowMs - createdMs < minAgeHours * 3_600_000) return null;
  }
  const effectivePayout = stat.avgPayout > 0 ? stat.avgPayout : rule.l3DefaultPayout;
  const maxAllowedSpend = effectivePayout * rule.l3PayoutMultiplier;
  if (effectivePayout <= 0 || stat.spend < maxAllowedSpend) return null;
  return `L3 ROI stop-loss: spend=$${stat.spend.toFixed(2)} >= ${rule.l3PayoutMultiplier}x payout ($${maxAllowedSpend.toFixed(2)}) with 0 conversions`;
}

/** 纯函数：按 L1 → L2 → L3 顺序评估单个媒体位是否命中止损规则。 */
export function evaluatePlacementRule(
  stat: PlacementStatRow,
  baselineLpCtr: number,
  rule: PlacementStopLossRule,
  nowMs = Date.now(),
): PlacementEvaluationMatch | null {
  if (!rule.enabled || stat.status === "blocked") return null;
  const inCooldown = stat.lastTriggeredAt !== null && nowMs - stat.lastTriggeredAt < rule.cooldownMs;
  const derived = derivePlacementMetrics(stat);
  const metrics = {
    ...derived,
    clicks: stat.clicks,
    conversions: stat.conversions,
    spend: stat.spend,
    revenue: stat.revenue,
    baselineLpCtr: Math.round(baselineLpCtr * 10_000) / 10_000,
  };

  const l1Reason = checkL1Fuse(stat, derived, rule, inCooldown);
  if (l1Reason) {
    return {
      campaignId: stat.campaignId,
      siteId: stat.siteId,
      tier: "L1",
      action: "blacklist",
      reason: l1Reason,
      metrics,
    };
  }
  const l2Reason = checkL2Filter(stat, derived, baselineLpCtr, rule, inCooldown);
  if (l2Reason) {
    return {
      campaignId: stat.campaignId,
      siteId: stat.siteId,
      tier: "L2",
      action: rule.l2Action,
      reason: l2Reason,
      metrics,
    };
  }
  const l3Reason = checkL3StopLoss(stat, rule, inCooldown, nowMs);
  if (l3Reason) {
    return {
      campaignId: stat.campaignId,
      siteId: stat.siteId,
      tier: "L3",
      action: "blacklist",
      reason: l3Reason,
      metrics,
    };
  }
  return null;
}

export interface FeishuPlacementCard {
  msg_type: "interactive";
  card: {
    config: { wide_screen_mode: boolean };
    header: { title: { tag: "plain_text"; content: string }; template: "red" | "orange" | "blue" };
    elements: Array<{ tag: "div"; text: { tag: "lark_md"; content: string } }>;
  };
}

/** 构建媒体位三层漏斗止损飞书互动审批/审计卡片。 */
export function buildFeishuPlacementCard(
  matches: readonly PlacementEvaluationMatch[],
  mode: RuleMode,
  nowMs = Date.now(),
): FeishuPlacementCard | null {
  if (matches.length === 0) return null;
  const bj = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  const hasL1 = matches.some((m) => m.tier === "L1");
  const modeLabel = mode === "auto" ? "已自动执行" : mode === "semi_auto" ? "待人工审批" : "Dry-Run 演练";
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: "plain_text", content: `媒体位止损 [${modeLabel}] ${matches.length} 项（${bj} 北京时间）` },
        template: hasL1 ? "red" : mode === "auto" ? "orange" : "blue",
      },
      elements: matches.slice(0, 20).map((m) => ({
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**[${m.tier} · ${m.action === "blacklist" ? "封禁" : "降价"}]** Campaign #${m.campaignId} · \`${m.siteId}\`\n` +
            `消耗 $${m.metrics.spend.toFixed(2)} | 点击 ${m.metrics.clicks} | 均停 ${(m.metrics.avgDwellMs / 1000).toFixed(1)}s | ` +
            `交互 ${(m.metrics.interactiveRate * 100).toFixed(1)}% | 到达#1 ${(m.metrics.scrollOffer1Rate * 100).toFixed(1)}% | LP CTR ${(m.metrics.lpCtr * 100).toFixed(1)}%\n` +
            `${m.reason}`,
        },
      })),
    },
  };
}

function readPlatformCredentials(env: Env): PlatformCredentials {
  const e = env as unknown as Record<string, string | undefined>;
  return {
    taboolaAccountId: e.TABOOLA_ACCOUNT_ID,
    taboolaToken: e.TABOOLA_ACCESS_TOKEN,
    outbrainMarketerId: e.OUTBRAIN_MARKETER_ID,
    outbrainToken: e.OUTBRAIN_ACCESS_TOKEN,
    metaAccessToken: e.META_ACCESS_TOKEN,
    customWebhookUrl: e.PLACEMENT_BLOCK_WEBHOOK_URL,
  };
}

async function applyPlacementMatch(
  env: Env,
  match: PlacementEvaluationMatch,
  rule: PlacementStopLossRule,
  creds: PlatformCredentials,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<{ mode: RuleMode; blocked: boolean }> {
  let proposalId: string | null = null;
  let platformStatus: string;
  let nextStatus: PlacementStatRow["status"];

  if (rule.mode === "dry_run") {
    platformStatus = "dry_run";
    nextStatus = "alerted";
  } else if (rule.mode === "semi_auto") {
    proposalId = await saveProposal(env.DB, {
      campaignId: match.campaignId,
      targetType: "zone",
      targetId: match.siteId,
      action: match.action,
      reason: match.reason,
      metrics: {
        clicks: match.metrics.clicks,
        conversions: match.metrics.conversions,
        spend: match.metrics.spend,
        revenue: match.metrics.revenue,
        roi: match.metrics.roi,
      },
    });
    nextStatus = "alerted";
    platformStatus = "awaiting_approval";
  } else {
    const actionRes = await executePlatformPlacementAction(
      {
        platform: rule.platform,
        campaignId: match.campaignId,
        siteId: match.siteId,
        action: match.action,
        bidReductionRatio: 0.45,
        dryRun: false,
      },
      creds,
      fetchImpl,
    );
    platformStatus = actionRes.status;
    // 仅在外部平台真实执行成功时才推进为 blocked / bid_lowered；失败/缺凭据回退 alerted 以便冷却后重试，杜绝漏封烧钱。
    nextStatus =
      actionRes.ok && actionRes.status === "executed"
        ? match.action === "blacklist"
          ? "blocked"
          : "bid_lowered"
        : "alerted";
  }

  await executeSql(
    env.DB,
    `UPDATE placement_stats
     SET status = ?, last_rule_tier = ?, last_triggered_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE campaign_id = ? AND site_id = ?`,
    [nextStatus, match.tier, nowMs, match.campaignId, match.siteId],
  );
  await executeSql(
    env.DB,
    `INSERT INTO placement_rule_audit_logs (
      id, campaign_id, site_id, tier, action, mode, reason, metrics_json, proposal_id, platform_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      match.campaignId,
      match.siteId,
      match.tier,
      match.action,
      rule.mode,
      match.reason,
      JSON.stringify(match.metrics),
      proposalId,
      platformStatus,
    ],
  );
  return { mode: rule.mode, blocked: nextStatus === "blocked" };
}

function applyGuardrailsToRule(
  rule: PlacementStopLossRule,
  match: PlacementEvaluationMatch,
  campActive: number,
  baselineLpCtr: number,
  alreadyBlocked: number,
): PlacementStopLossRule {
  if (rule.mode !== "auto") return rule;
  const maxAutoBlocks = Math.max(1, Math.ceil(campActive * 0.2));
  const lpOutageSuspected = campActive >= 5 && baselineLpCtr === 0 && match.tier !== "L3";
  const overBlockCap = match.action === "blacklist" && alreadyBlocked >= maxAutoBlocks;
  return lpOutageSuspected || overBlockCap ? { ...rule, mode: "semi_auto" } : rule;
}

async function notifyPlacementBuckets(
  webhookUrl: string | undefined,
  buckets: Map<RuleMode, PlacementEvaluationMatch[]>,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  if (!webhookUrl) return;
  for (const [mode, list] of buckets.entries()) {
    const card = buildFeishuPlacementCard(list, mode, nowMs);
    if (card) await sendFeishuAlarmCard(webhookUrl, card as never, fetchImpl);
  }
}

async function loadActivePlacementRows(db: Env["DB"], campaignId?: string): Promise<Record<string, unknown>[]> {
  const scoped = campaignId?.trim() || undefined;
  if (scoped) {
    return queryAll<Record<string, unknown>>(
      db,
      "SELECT * FROM placement_stats WHERE status <> 'blocked' AND campaign_id = ? ORDER BY spend DESC LIMIT 2000",
      [scoped],
    );
  }
  return queryAll<Record<string, unknown>>(
    db,
    "SELECT * FROM placement_stats WHERE status <> 'blocked' ORDER BY campaign_id, spend DESC LIMIT 2000",
  );
}

/** Cron 主流程：扫描活跃媒体位，按 Campaign 规则执行 dry_run / semi_auto / auto 并记录审计日志。 */
export async function runPlacementStopLossCron(
  env: Env,
  nowMs = Date.now(),
  fetchImpl: typeof fetch = fetch,
  opts?: { campaignId?: string },
): Promise<{ evaluated: number; matched: number; dryRun: number; proposed: number; executed: number }> {
  const rawRows = await loadActivePlacementRows(env.DB, opts?.campaignId);
  if (rawRows.length === 0) {
    return { evaluated: 0, matched: 0, dryRun: 0, proposed: 0, executed: 0 };
  }

  const stats = rawRows.map(mapStatRow);
  const baselines = computeCampaignLpCtrBaseline(stats);
  const activeCounts = new Map<string, number>();
  for (const s of stats) activeCounts.set(s.campaignId, (activeCounts.get(s.campaignId) ?? 0) + 1);
  const autoBlockedCounts = new Map<string, number>();
  const ruleCache = new Map<string, PlacementStopLossRule>();
  const creds = readPlatformCredentials(env);
  const notifyBuckets = new Map<RuleMode, PlacementEvaluationMatch[]>();
  const counts = { dry_run: 0, semi_auto: 0, auto: 0 };

  for (const stat of stats) {
    const rule = ruleCache.get(stat.campaignId) ?? (await getEffectivePlacementRule(env.DB, stat.campaignId));
    ruleCache.set(stat.campaignId, rule);
    const baselineLpCtr = baselines.get(stat.campaignId) ?? 0;
    const match = evaluatePlacementRule(stat, baselineLpCtr, rule, nowMs);
    if (!match) continue;
    const alreadyBlocked = autoBlockedCounts.get(stat.campaignId) ?? 0;
    const effectiveRule = applyGuardrailsToRule(
      rule,
      match,
      activeCounts.get(stat.campaignId) ?? 1,
      baselineLpCtr,
      alreadyBlocked,
    );
    const { mode, blocked } = await applyPlacementMatch(env, match, effectiveRule, creds, nowMs, fetchImpl);
    if (blocked) autoBlockedCounts.set(stat.campaignId, alreadyBlocked + 1);
    counts[mode]++;
    const list = notifyBuckets.get(mode) ?? [];
    list.push(match);
    notifyBuckets.set(mode, list);
  }

  await notifyPlacementBuckets(env.FEISHU_WEBHOOK_URL, notifyBuckets, nowMs, fetchImpl);

  const matched = counts.dry_run + counts.semi_auto + counts.auto;
  return {
    evaluated: stats.length,
    matched,
    dryRun: counts.dry_run,
    proposed: counts.semi_auto,
    executed: counts.auto,
  };
}
