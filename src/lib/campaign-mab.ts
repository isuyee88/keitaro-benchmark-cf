/**
 * campaign-mab.ts —— Campaign 维度多 Offer 智能调权（MAB）API 支撑。
 *
 * 数据来源：
 * - 每个 Flow 的 offer 池当前权重：flow_offer_pool
 * - 近 7d 每 Offer 点击数：Analytics Engine（index1=campaignId, blob2=offerId 聚合）
 * - 近 7d 每 Offer 转化收入：D1 conversions（status='approved'）
 * - 推荐权重：computeMabOfferWeights（贝叶斯平滑 EPC + 10% 探索下限 + 总和=100）
 *
 * 应用：直接 UPDATE flow_offer_pool.weight —— 既有的 flow_campaign_publications 触发器会自动
 * bump generation，使线上 live-config 路由重读，无需额外失效缓存。
 */
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
// AnalyticsSQLBinding 为 worker-configuration.d.ts 的内建全局类型，勿从此处 import。
import { batchInsertAdminLogs } from "./admin-logs";
import { clickAeDataset, clickAeTable } from "./ae-dataset";
import { executeBatch, prepareStmt, queryAll, queryOne } from "../infra/db";
import { queryReport } from "./report";
import { computeMabOfferWeights } from "./mab-weights";

export const MAB_LOOKBACK_DAYS = 7;

export interface MabOfferRow {
  offerId: string;
  clicks: number;
  revenue: number;
  conversions: number;
  currentWeight: number;
  recommendedWeight: number;
}

export interface MabFlowPlan {
  flowId: string;
  flowName: string;
  offers: MabOfferRow[];
}

export interface MabStats {
  flows: number;
  offers: number;
  byFlow: MabFlowPlan[];
}

interface FlowRow {
  flow_id: number;
  flow_name: string;
}
interface OfferPoolRow {
  offer_id: number;
  weight: number;
}
interface AeOfferRow {
  offerId: string;
  clicks: number;
}
interface ConvOfferRow {
  offerId: string;
  conversions: number;
  revenue: number;
}

/** 读取 Campaign 关联 active Flows 的 offer 池、以及每 Offer 的点击/转化统计。 */
export async function loadCampaignMabStats(
  db: D1Database,
  analytics: AnalyticsSQLBinding,
  campaignId: string,
): Promise<MabStats> {
  const flows = await queryAll<FlowRow>(
    db,
    `SELECT DISTINCT f.id AS flow_id, f.name AS flow_name FROM flows f LEFT JOIN campaign_flows cf ON cf.flow_id = f.id WHERE f.archived_at IS NULL AND f.state = 'active' AND (CAST(f.campaign_id AS TEXT) = ? OR CAST(cf.campaign_id AS TEXT) = ?) ORDER BY f.id`,
    [campaignId, campaignId],
  );
  const since = new Date(Date.now() - MAB_LOOKBACK_DAYS * 24 * 3600_000).toISOString();
  const aeSql = `SELECT blob2 AS offerId, COUNT() AS clicks FROM ${clickAeTable(clickAeDataset(undefined))} WHERE index1 = $campaign AND timestamp >= $since GROUP BY blob2`;
  const aeRows = await queryReport<AeOfferRow>(analytics, {
    sql: aeSql,
    params: { campaign: campaignId, since } as Record<string, string | number>,
  });
  const clickByOffer = new Map(aeRows.map((r) => [String(r.offerId), Number(r.clicks) || 0]));
  const convRows = await queryAll<ConvOfferRow>(
    db,
    `SELECT offer_id AS offerId, COUNT(*) AS conversions, SUM(revenue) AS revenue FROM conversions WHERE campaign_id = ? AND offer_id IS NOT NULL AND offer_id != '' AND status = 'approved' AND created_at >= ? GROUP BY offer_id`,
    [campaignId, since],
  );
  const convByOffer = new Map(
    convRows.map((r) => [
      String(r.offerId),
      { conversions: Number(r.conversions) || 0, revenue: Number(r.revenue) || 0 },
    ]),
  );

  const byFlow: MabFlowPlan[] = [];
  for (const flow of flows) {
    const pool = await queryAll<OfferPoolRow>(
      db,
      "SELECT offer_id, weight FROM flow_offer_pool WHERE flow_id = ? ORDER BY position ASC, id ASC",
      [flow.flow_id],
    );
    if (!pool.length) continue;
    const statsRows = pool.map((row) => {
      const offerId = String(row.offer_id);
      const conv = convByOffer.get(offerId) ?? { conversions: 0, revenue: 0 };
      return {
        offerId,
        clicks: clickByOffer.get(offerId) ?? 0,
        revenue: conv.revenue,
        conversions: conv.conversions,
        currentWeight: Number(row.weight),
        recommendedWeight: 0,
      };
    });
    const weights = computeMabOfferWeights(
      statsRows.map((o) => ({
        offerId: o.offerId,
        clicks: o.clicks,
        revenue: o.revenue,
        currentWeight: o.currentWeight,
      })),
      { minFloorPct: 10 },
    );
    const weightByOffer = new Map(weights.map((w) => [w.offerId, w.recommendedWeight]));
    byFlow.push({
      flowId: String(flow.flow_id),
      flowName: flow.flow_name,
      offers: statsRows.map((o) => ({ ...o, recommendedWeight: weightByOffer.get(o.offerId) ?? o.currentWeight })),
    });
  }

  return {
    flows: byFlow.length,
    offers: byFlow.reduce((s, f) => s + f.offers.length, 0),
    byFlow,
  };
}

export interface MabWeightChange {
  flowId: string;
  offerId: string;
  before: number;
  after: number;
}

export interface ApplyMabOptions {
  campaignId?: string;
  actor?: string;
}

export interface ApplyMabResult {
  flows: number;
  offers: number;
  applied: number;
  changes: MabWeightChange[];
}

export async function applyCampaignMabPlan(
  db: D1Database,
  plan: MabStats,
  options?: ApplyMabOptions,
): Promise<ApplyMabResult> {
  let flows = 0;
  let offers = 0;
  const pending: Array<{
    stmt: D1PreparedStatement;
    flowId: string;
    offerId: string;
    before: number;
    after: number;
  }> = [];
  for (const flow of plan.byFlow) {
    if (!flow.offers.length) continue;
    offers += flow.offers.length;
    flows += 1;
    for (const offer of flow.offers) {
      const weight = Math.max(0, Math.min(100, Math.round(offer.recommendedWeight)));
      pending.push({
        stmt: prepareStmt(db, "UPDATE flow_offer_pool SET weight = ? WHERE flow_id = ? AND offer_id = ?", [
          weight,
          Number(flow.flowId),
          Number(offer.offerId),
        ]),
        flowId: flow.flowId,
        offerId: offer.offerId,
        before: offer.currentWeight,
        after: weight,
      });
    }
  }
  const results = await executeBatch(
    db,
    pending.map((item) => item.stmt),
  );
  let applied = 0;
  const changes: MabWeightChange[] = [];
  for (let i = 0; i < pending.length; i += 1) {
    if (Number(results[i]?.meta?.changes ?? 0) > 0) {
      applied += 1;
      const item = pending[i];
      changes.push({ flowId: item.flowId, offerId: item.offerId, before: item.before, after: item.after });
    }
  }
  if (applied > 0 && options?.campaignId) {
    await batchInsertAdminLogs(db, [
      {
        category: "audit",
        entityType: "campaign",
        entityId: options.campaignId,
        action: "mab_apply",
        metadata: JSON.stringify({
          actor: options.actor?.trim() || "unknown",
          lookbackDays: MAB_LOOKBACK_DAYS,
          flows,
          offers,
          applied,
          changes,
        }),
      },
    ]);
  }
  return { flows, offers, applied, changes };
}

export interface RevertMabResult {
  ok: boolean;
  error?: string;
  sourceAuditId?: number;
  reverted: number;
  changes: MabWeightChange[];
}

function parseMabAuditChanges(raw: string | null): MabWeightChange[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { changes?: unknown };
    if (!Array.isArray(parsed.changes)) return [];
    return parsed.changes.filter(
      (c): c is MabWeightChange =>
        Boolean(c) &&
        typeof c === "object" &&
        typeof (c as MabWeightChange).flowId === "string" &&
        typeof (c as MabWeightChange).offerId === "string" &&
        typeof (c as MabWeightChange).before === "number" &&
        Number.isFinite((c as MabWeightChange).before),
    );
  } catch {
    return [];
  }
}

/** Reverts a campaign's flow_offer_pool weights to the `before` snapshot from its latest `mab_apply` audit log. */
export async function revertCampaignMabPlan(
  db: D1Database,
  campaignId: string,
  actor?: string,
): Promise<RevertMabResult> {
  const latest = await queryOne<{ id: number; metadata: string | null }>(
    db,
    `SELECT id, metadata FROM admin_logs
     WHERE category = 'audit' AND entity_type = 'campaign' AND entity_id = ? AND action = 'mab_apply'
     ORDER BY id DESC LIMIT 1`,
    [campaignId],
  );
  const snapshot = parseMabAuditChanges(latest?.metadata ?? null);
  if (!latest || !snapshot.length) {
    return { ok: false, error: "no mab_apply snapshot found", reverted: 0, changes: [] };
  }

  const pending = snapshot.map((item) => {
    const targetWeight = Math.max(0, Math.min(100, Math.round(item.before)));
    return {
      stmt: prepareStmt(db, "UPDATE flow_offer_pool SET weight = ? WHERE flow_id = ? AND offer_id = ?", [
        targetWeight,
        Number(item.flowId),
        Number(item.offerId),
      ]),
      flowId: item.flowId,
      offerId: item.offerId,
      before: item.after,
      after: targetWeight,
    };
  });
  const results = await executeBatch(
    db,
    pending.map((item) => item.stmt),
  );
  let reverted = 0;
  const changes: MabWeightChange[] = [];
  for (let i = 0; i < pending.length; i += 1) {
    if (Number(results[i]?.meta?.changes ?? 0) > 0) {
      reverted += 1;
      const item = pending[i];
      changes.push({ flowId: item.flowId, offerId: item.offerId, before: item.before, after: item.after });
    }
  }

  if (reverted > 0) {
    await batchInsertAdminLogs(db, [
      {
        category: "audit",
        entityType: "campaign",
        entityId: campaignId,
        action: "mab_revert",
        metadata: JSON.stringify({
          actor: actor?.trim() || "unknown",
          sourceAuditId: latest.id,
          reverted,
          changes,
        }),
      },
    ]);
  }
  return { ok: true, sourceAuditId: latest.id, reverted, changes };
}
