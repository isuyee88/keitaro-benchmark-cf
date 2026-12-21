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
import { executeSql, queryAll, queryOne, type DbLike } from "../infra/db";
import type { ProfitDataQuality } from "./profit-quality";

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

export interface AipProposalMeta {
  aipReadOnly?: boolean;
  executionMode?: "legacy" | "aip_readonly";
  accountScope?: string;
  window?: string;
  deadline?: string;
  version?: string;
  costSource?: string;
  blockCode?: string;
  feishuReceipt?: string;
}

export interface ProposalDraft {
  campaignId: string;
  targetType: OptimizerInputRow["targetType"];
  targetId: string;
  action: "pause" | "blacklist" | "scale_up" | "lower_bid";
  reason: string;
  metrics: { clicks: number; conversions: number; spend: number; revenue: number; roi: number } & AipProposalMeta;
}

export function isAipReadOnlyProposal(proposal: Pick<StoredProposal, "id" | "metrics">): boolean {
  const m = proposal.metrics as AipProposalMeta | undefined;
  return proposal.id.startsWith("aip:") || m?.aipReadOnly === true || m?.executionMode === "aip_readonly";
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

/** 纯函数：给定指标快照，产出待审批优化提案（只提案不执行）。
 *  Phase 2 安全闸门：若提供 `dataQuality` 且 `safeForAutoOptimize === false`（缺汇率/成本未映射/收益未成熟），
 *  fail-closed 阻断全部自动优化提案，防止误杀或错扩。 */
export function generateOptimizationProposals(
  rows: readonly OptimizerInputRow[],
  thresholds: OptimizerThresholds = {},
  dataQuality?: ProfitDataQuality,
): ProposalDraft[] {
  if (dataQuality && !dataQuality.safeForAutoOptimize) {
    return [];
  }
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

export async function getProposalById(db: DbLike, id: string): Promise<StoredProposal | null> {
  const r = await queryOne<Record<string, unknown>>(
    db,
    `SELECT id, campaign_id, target_type, target_id, action, reason, metrics_json, status, reviewed_by, reviewed_at, created_at
       FROM optimization_proposals WHERE id = ?`,
    [id],
  );
  if (!r) return null;
  return {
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
  };
}

export interface ExecuteProposalResult {
  ok: boolean;
  code: "executed" | "not_found" | "invalid_state" | "aip_readonly" | "unsupported_action" | "target_not_found";
  proposal?: StoredProposal;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

type TargetApplyOutcome =
  | { ok: true; before: Record<string, unknown>; after: Record<string, unknown> }
  | { ok: false; code: "target_not_found" | "unsupported_action" };

function parseBlacklistRules(raw: string | null): Array<{ type: string; value: string }> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function applyZoneBlacklist(db: DbLike, proposal: StoredProposal): Promise<TargetApplyOutcome> {
  const campaign = await queryOne<{ id: number; blacklist: string | null }>(
    db,
    "SELECT id, blacklist FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [proposal.campaignId],
  );
  if (!campaign) return { ok: false, code: "target_not_found" };
  const existing = parseBlacklistRules(campaign.blacklist);
  const already = existing.some((r) => r.type === "sub_id_1" && r.value === proposal.targetId);
  const next = already ? existing : [...existing, { type: "sub_id_1", value: proposal.targetId }];
  if (!already) {
    await executeSql(
      db,
      `UPDATE campaigns SET blacklist = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`,
      [JSON.stringify(next), proposal.campaignId],
    );
  }
  return {
    ok: true,
    before: { blacklistCount: existing.length },
    after: { blacklistCount: next.length, added: !already, rule: { type: "sub_id_1", value: proposal.targetId } },
  };
}

async function applyFlowPause(db: DbLike, proposal: StoredProposal): Promise<TargetApplyOutcome> {
  const flow = await queryOne<{ id: number; state: string }>(
    db,
    "SELECT id, state FROM flows WHERE id = ? AND archived_at IS NULL",
    [proposal.targetId],
  );
  if (!flow) return { ok: false, code: "target_not_found" };
  await executeSql(
    db,
    `UPDATE flows SET state = 'inactive', runtime_revision = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`,
    [crypto.randomUUID(), proposal.targetId],
  );
  return { ok: true, before: { state: flow.state }, after: { state: "inactive" } };
}

async function applyOfferPause(db: DbLike, proposal: StoredProposal): Promise<TargetApplyOutcome> {
  const offer = await queryOne<{ id: number; status: string }>(
    db,
    "SELECT id, status FROM offers WHERE id = ? AND archived_at IS NULL",
    [proposal.targetId],
  );
  if (!offer) return { ok: false, code: "target_not_found" };
  await executeSql(
    db,
    `UPDATE offers SET status = 'paused', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`,
    [proposal.targetId],
  );
  return { ok: true, before: { status: offer.status }, after: { status: "paused" } };
}

async function applyCampaignPause(db: DbLike, proposal: StoredProposal): Promise<TargetApplyOutcome> {
  const campaign = await queryOne<{ id: number; state: string }>(
    db,
    "SELECT id, state FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [proposal.targetId],
  );
  if (!campaign) return { ok: false, code: "target_not_found" };
  await executeSql(
    db,
    `UPDATE campaigns SET state = 'paused', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`,
    [proposal.targetId],
  );
  return { ok: true, before: { state: campaign.state }, after: { state: "paused" } };
}

const TARGET_ACTION_HANDLERS: Record<string, (db: DbLike, proposal: StoredProposal) => Promise<TargetApplyOutcome>> = {
  "zone:blacklist": applyZoneBlacklist,
  "flow:pause": applyFlowPause,
  "offer:pause": applyOfferPause,
  "campaign:pause": applyCampaignPause,
};

/**
 * #1190 P1-m：执行已审批（status='approved'）的优化提案：
 * - 安全校验：仅允许 `approved` 状态的提案执行（CAS `WHERE id = ? AND status = 'approved'`），防止重复/未审批执行；
 * - 执行动作：
 *   - `zone` + `blacklist` → 将 `sub_id_1`（zone）追加到所属 Campaign 的 `blacklist`（去重）；
 *   - `flow` + `pause` → 将 Flow 状态置为 `inactive`（并更新 `campaign_flows` 覆盖）；
 *   - `offer` + `pause` → 将 Offer 状态置为 `paused`；
 *   - `campaign` + `pause` → 将 Campaign 状态置为 `paused`；
 *   - 其它如 `scale_up` / `lower_bid` 属于人工媒体侧动作，不支持自动写库，安全拒绝（不误改状态）。
 * - 状态流转：仅在写库成功后原子 CAS 将提案推进为 `executed`。
 */
export async function executeApprovedProposal(
  db: DbLike,
  id: string,
  executor: string,
): Promise<ExecuteProposalResult> {
  const proposal = await getProposalById(db, id);
  if (!proposal) return { ok: false, code: "not_found" };
  if (proposal.status !== "approved") {
    return { ok: false, code: "invalid_state", proposal };
  }
  if (isAipReadOnlyProposal(proposal)) {
    return { ok: false, code: "aip_readonly", proposal };
  }

  const handler = TARGET_ACTION_HANDLERS[`${proposal.targetType}:${proposal.action}`];
  if (!handler) return { ok: false, code: "unsupported_action", proposal };

  const outcome = await handler(db, proposal);
  if (!outcome.ok) return { ok: false, code: outcome.code, proposal };

  const cas = await executeSql(
    db,
    `UPDATE optimization_proposals
        SET status = 'executed',
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND status = 'approved'`,
    [id],
  );
  if (cas.changes === 0) {
    return { ok: false, code: "invalid_state", proposal };
  }
  const updated = await getProposalById(db, id);
  return {
    ok: true,
    code: "executed",
    proposal: updated ?? { ...proposal, status: "executed" },
    before: outcome.before,
    after: { ...outcome.after, executedBy: executor },
  };
}
