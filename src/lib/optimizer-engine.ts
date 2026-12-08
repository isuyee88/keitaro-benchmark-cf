/**
 * optimizer-engine.ts —— #987 优化引擎 P0（只提案不执行：止损/扩量建议）+ #985 提案表读写。
 *
 * 原则：
 * - 纯确定性规则（不接 LLM、不自动执行媒体写操作）：所有建议均以 status='pending' 写入
 *   optimization_proposals，等待人工审批（或飞书卡片审批）后才允许外部执行器消费。
 * - 规则口径（对齐 push-optimization-playbook）：
 *   1) 止损（blacklist/pause）：spend >= stopLossMultiplier * payout 且 conversions === 0；
 *   2) 亏损止损：spend >= minSpendForRoiCheck 且 roi <= minRoiStopLoss（默认 -40%）；
 *   3) 扩量（scale_up）：conversions >= minConversionsForScale 且 roi >= minRoiScaleUp（默认 +30%）。
 */
import { executeSql, queryAll, type DbLike } from "../infra/db";

export interface OptimizerInputRow {
  campaignId: string;
  targetType: "zone" | "flow" | "offer" | "campaign";
  targetId: string;
  clicks: number;
  conversions: number;
  spend: number;
  revenue: number;
  /** 目标单转化平均 payout（用于 2x payout 零转化止损判定）。 */
  payout?: number;
}

export interface OptimizerThresholds {
  stopLossPayoutMultiplier?: number;
  minSpendForRoiCheck?: number;
  minRoiStopLoss?: number;
  minConversionsForScale?: number;
  minRoiScaleUp?: number;
}

export interface ProposalDraft {
  campaignId: string;
  targetType: OptimizerInputRow["targetType"];
  targetId: string;
  action: "pause" | "blacklist" | "scale_up" | "lower_bid";
  reason: string;
  metrics: { clicks: number; conversions: number; spend: number; revenue: number; roi: number };
}

export interface StoredProposal extends ProposalDraft {
  id: string;
  status: "pending" | "approved" | "rejected" | "executed" | "expired";
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

const DEFAULTS = {
  stopLossPayoutMultiplier: 2,
  minSpendForRoiCheck: 10,
  minRoiStopLoss: -40,
  minConversionsForScale: 3,
  minRoiScaleUp: 30,
  minClicksForStopLoss: 15,
};

function computeRoi(spend: number, revenue: number): number {
  if (spend <= 0) return revenue > 0 ? 100 : 0;
  return Math.round(((revenue - spend) / spend) * 1000) / 10;
}

/** 贝叶斯平滑 CR（Beta(1, 99) 先验，避免 1-2 次点击偶然未转化就误杀潜在高价值 Zone）。 */
export function bayesianSmoothedCr(clicks: number, conversions: number): number {
  const safeClicks = Math.max(0, clicks);
  const safeConv = Math.max(0, conversions);
  return Math.round(((safeConv + 0.5) / (safeClicks + 50)) * 10000) / 10000;
}

function evaluateRow(row: OptimizerInputRow, cfg: typeof DEFAULTS): ProposalDraft | null {
  const roi = computeRoi(row.spend, row.revenue);
  const smoothedCr = bayesianSmoothedCr(row.clicks, row.conversions);
  const metrics = { clicks: row.clicks, conversions: row.conversions, spend: row.spend, revenue: row.revenue, roi };
  const stopAction = row.targetType === "zone" ? "blacklist" : "pause";

  // 样本量置信度守卫：点击数低于 minClicksForStopLoss 且未达到 3x payout 绝对上限时不急于误杀
  const enoughSample = row.clicks >= cfg.minClicksForStopLoss;

  if (
    row.conversions === 0 &&
    row.payout &&
    row.payout > 0 &&
    ((enoughSample && row.spend >= row.payout * cfg.stopLossPayoutMultiplier) ||
      row.spend >= row.payout * (cfg.stopLossPayoutMultiplier * 1.5))
  ) {
    return {
      campaignId: row.campaignId,
      targetType: row.targetType,
      targetId: row.targetId,
      action: stopAction,
      reason: `Spent $${row.spend.toFixed(2)} across ${row.clicks} clicks with 0 conversions (smoothedCR=${(smoothedCr * 100).toFixed(2)}%)`,
      metrics,
    };
  }
  if (enoughSample && row.spend >= cfg.minSpendForRoiCheck && roi <= cfg.minRoiStopLoss) {
    return {
      campaignId: row.campaignId,
      targetType: row.targetType,
      targetId: row.targetId,
      action: stopAction,
      reason: `ROI ${roi}% <= ${cfg.minRoiStopLoss}% on $${row.spend.toFixed(2)} spend (${row.clicks} clicks)`,
      metrics,
    };
  }
  if (row.conversions >= cfg.minConversionsForScale && roi >= cfg.minRoiScaleUp) {
    return {
      campaignId: row.campaignId,
      targetType: row.targetType,
      targetId: row.targetId,
      action: "scale_up",
      reason: `Profitable ${row.targetType} (${row.conversions} convs, ROI ${roi}% >= ${cfg.minRoiScaleUp}%)`,
      metrics,
    };
  }
  return null;
}

/** 纯函数：给定指标快照，产出待审批优化提案（只提案不执行）。 */
export function generateOptimizationProposals(
  rows: readonly OptimizerInputRow[],
  thresholds: OptimizerThresholds = {},
): ProposalDraft[] {
  const cfg = { ...DEFAULTS, ...thresholds };
  const out: ProposalDraft[] = [];
  for (const row of rows) {
    const draft = evaluateRow(row, cfg);
    if (draft) out.push(draft);
  }
  return out;
}

export async function saveProposal(db: DbLike, draft: ProposalDraft, id = crypto.randomUUID()): Promise<string> {
  await executeSql(
    db,
    `INSERT INTO optimization_proposals (id, campaign_id, target_type, target_id, action, reason, metrics_json, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
    [id, draft.campaignId, draft.targetType, draft.targetId, draft.action, draft.reason, JSON.stringify(draft.metrics)],
  );
  return id;
}

export async function listProposals(
  db: DbLike,
  status?: StoredProposal["status"],
  limit = 50,
): Promise<StoredProposal[]> {
  const safeLimit = Math.min(Math.max(1, limit), 200);
  const rows = status
    ? await queryAll<Record<string, unknown>>(
        db,
        `SELECT id, campaign_id, target_type, target_id, action, reason, metrics_json, status, reviewed_by, reviewed_at, created_at
           FROM optimization_proposals WHERE status = ? ORDER BY created_at DESC LIMIT ?`,
        [status, safeLimit],
      )
    : await queryAll<Record<string, unknown>>(
        db,
        `SELECT id, campaign_id, target_type, target_id, action, reason, metrics_json, status, reviewed_by, reviewed_at, created_at
           FROM optimization_proposals ORDER BY created_at DESC LIMIT ?`,
        [safeLimit],
      );
  return rows.map((r) => ({
    id: String(r.id),
    campaignId: String(r.campaign_id),
    targetType: r.target_type as StoredProposal["targetType"],
    targetId: String(r.target_id),
    action: r.action as StoredProposal["action"],
    reason: String(r.reason),
    metrics: JSON.parse(String(r.metrics_json ?? "{}")) as StoredProposal["metrics"],
    status: r.status as StoredProposal["status"],
    reviewedBy: r.reviewed_by == null ? null : String(r.reviewed_by),
    reviewedAt: r.reviewed_at == null ? null : String(r.reviewed_at),
    createdAt: String(r.created_at),
  }));
}

export async function reviewProposal(
  db: DbLike,
  id: string,
  decision: "approved" | "rejected",
  reviewer: string,
): Promise<boolean> {
  const res = await executeSql(
    db,
    `UPDATE optimization_proposals
        SET status = ?, reviewed_by = ?, reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND status = 'pending'`,
    [decision, reviewer, id],
  );
  return res.changes > 0;
}
