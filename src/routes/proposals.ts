/**
 * routes/proposals.ts —— #985/#987 优化提案审阅与生成 API + #984 sync_jobs 注册表查询。
 * 挂在 /api/admin/proposals 下（受 requireAdmin 保护）。
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { adminClaimsOf } from "../lib/auth";
import {
  executeApprovedProposal,
  generateOptimizationProposals,
  isAipReadOnlyProposal,
  listProposals,
  reviewProposal,
  saveProposal,
  type StoredProposal,
} from "../lib/optimizer-engine";
import { BUILTIN_SYNC_JOBS, listSyncJobs } from "../lib/sync-jobs";
import { readZoneOptimizerInputs } from "../lib/zone-conv-rollup";
import { buildFeishuProposalCard } from "../lib/feishu-proposal";
import { sendFeishuAlarmCard } from "../lib/feishu-alarm";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { syncCampaignFlows } from "../lib/flow-config";
import { syncCampaignConfig } from "../lib/campaign-config";
import { queryOne } from "../infra/db";

const evaluateSchema = z.object({
  rows: z
    .array(
      z.object({
        campaignId: z.string().min(1).max(64),
        targetType: z.enum(["zone", "flow", "offer", "campaign"]),
        targetId: z.string().min(1).max(128),
        clicks: z.number().min(0),
        conversions: z.number().min(0),
        spend: z.number().min(0),
        revenue: z.number().min(0),
        payout: z.number().min(0).optional(),
      }),
    )
    .max(500),
  persist: z.boolean().default(false),
});

export const proposals = new Hono<{ Bindings: Env }>();

proposals.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const rawStatus = c.req.query("status");
  const validStatuses = new Set(["pending", "approved", "rejected", "executed", "expired"]);
  const status = rawStatus && validStatuses.has(rawStatus) ? (rawStatus as StoredProposal["status"]) : undefined;
  const items = (await listProposals(c.env.DB, status)).map((item) => ({
    ...item,
    executionMode: isAipReadOnlyProposal(item) ? ("aip_readonly" as const) : ("legacy" as const),
  }));
  return c.json({ ok: true, items });
});

proposals.post("/evaluate", async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = evaluateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "invalid evaluate payload" }, 400);
  const drafts = generateOptimizationProposals(parsed.data.rows);
  if (!parsed.data.persist) return c.json({ ok: true, dryRun: true, proposals: drafts });
  const savedIds: string[] = [];
  for (const draft of drafts) savedIds.push(await saveProposal(c.env.DB, draft));
  const card = buildFeishuProposalCard(drafts);
  const webhook = c.env.FEISHU_WEBHOOK_URL;
  const feishuNotified = card && webhook ? await sendFeishuAlarmCard(webhook, card as never) : false;
  return c.json({
    ok: true,
    dryRun: false,
    created: savedIds.length,
    ids: savedIds,
    feishuNotified,
    proposals: drafts,
  });
});

proposals.post("/:id/review", async (c) => {
  c.header("Cache-Control", "no-store");
  const body = (await c.req.json().catch(() => ({}))) as { decision?: unknown };
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return c.json({ ok: false, status: 400, error: "decision must be approved or rejected" }, 400);
  }
  const reviewer = adminClaimsOf(c)?.sub ?? "admin";
  const id = c.req.param("id");
  const updated = await reviewProposal(c.env.DB, id, body.decision, reviewer);
  if (!updated) return c.json({ ok: false, status: 404, error: "pending proposal not found" }, 404);
  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "optimizer",
      entityType: "optimization_proposal",
      entityId: id,
      action: `proposal_${body.decision}`,
      metadata: JSON.stringify({ decision: body.decision, reviewedBy: reviewer }),
    },
  ]);
  return c.json({ ok: true, id, decision: body.decision, reviewedBy: reviewer });
});

const APPLY_ERROR_STATUS: Record<string, 404 | 409 | 422> = {
  not_found: 404,
  target_not_found: 404,
  invalid_state: 409,
  aip_readonly: 409,
  unsupported_action: 422,
};

async function refreshProposalTargetCache(
  env: Env,
  proposal: StoredProposal,
  defer?: (task: Promise<unknown>) => void,
): Promise<void> {
  const run = async () => {
    if ((proposal.targetType === "zone" || proposal.targetType === "campaign") && env.DOMAIN_CONFIG_CACHE) {
      await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, proposal.campaignId, env).catch(() => {});
      const campRow = await queryOne<Record<string, unknown>>(
        env.DB,
        "SELECT * FROM campaigns WHERE id = ? AND archived_at IS NULL",
        [proposal.campaignId],
      ).catch(() => null);
      if (campRow) await syncCampaignConfig(env.DOMAIN_CONFIG_CACHE, campRow).catch(() => {});
    } else if (proposal.targetType === "flow") {
      await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, proposal.campaignId, env).catch(() => {});
    }
  };
  if (defer) {
    defer(run());
    return;
  }
  await run();
}

async function logRejectedProposalApply(
  db: Env["DB"],
  id: string,
  executor: string,
  result: Awaited<ReturnType<typeof executeApprovedProposal>>,
  status: number,
): Promise<void> {
  const prop = result.proposal;
  await batchInsertAdminLogs(db, [
    {
      category: "optimizer",
      entityType: "optimization_proposal",
      entityId: id,
      action: "proposal_apply_rejected",
      status,
      error: result.code,
      metadata: JSON.stringify({
        executor,
        proposalStatus: prop?.status ?? null,
        targetType: prop?.targetType ?? null,
        proposalAction: prop?.action ?? null,
      }),
    },
  ]);
}

proposals.post("/:id/apply", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.req.param("id");
  const executor = adminClaimsOf(c)?.sub ?? "admin";
  const result = await executeApprovedProposal(c.env.DB, id, executor);
  if (!result.ok) {
    const status = APPLY_ERROR_STATUS[result.code] ?? 400;
    await logRejectedProposalApply(c.env.DB, id, executor, result, status);
    return c.json({ ok: false, status, error: result.code, currentStatus: result.proposal?.status }, status);
  }

  // 同步失效/发布受影响的 Campaign 缓存快照（失败不阻断已落库的 executed 状态，由后续发布/缓存兜底）。
  const p = result.proposal!;
  await refreshProposalTargetCache(c.env, p);

  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "optimizer",
      entityType: "optimization_proposal",
      entityId: id,
      action: "proposal_executed",
      status: 200,
      metadata: JSON.stringify({
        campaignId: p.campaignId,
        targetType: p.targetType,
        targetId: p.targetId,
        proposalAction: p.action,
        executedBy: executor,
        before: result.before,
        after: result.after,
      }),
    },
  ]);

  return c.json({
    ok: true,
    id,
    status: "executed",
    executedBy: executor,
    proposal: p,
    before: result.before,
    after: result.after,
  });
});

proposals.post("/evaluate-zones", async (c) => {
  c.header("Cache-Control", "no-store");
  const body = (await c.req.json().catch(() => ({}))) as {
    hours?: unknown;
    campaignId?: unknown;
    defaultPayout?: unknown;
    persist?: unknown;
  };
  const hours = typeof body.hours === "number" && body.hours >= 1 && body.hours <= 720 ? Math.round(body.hours) : 24;
  const sinceHourUtc = new Date(Date.now() - hours * 3_600_000).toISOString().slice(0, 13) + ":00:00.000Z";
  const rows = await readZoneOptimizerInputs(c.env.DB, {
    sinceHourUtc,
    campaignId: typeof body.campaignId === "string" && body.campaignId.trim() ? body.campaignId.trim() : undefined,
    defaultPayout: typeof body.defaultPayout === "number" && body.defaultPayout > 0 ? body.defaultPayout : undefined,
  });
  const drafts = generateOptimizationProposals(rows);
  if (body.persist !== true)
    return c.json({ ok: true, dryRun: true, sinceHourUtc, scannedZones: rows.length, proposals: drafts });
  const ids: string[] = [];
  for (const draft of drafts) ids.push(await saveProposal(c.env.DB, draft));
  const card = buildFeishuProposalCard(drafts);
  const webhook = c.env.FEISHU_WEBHOOK_URL;
  const feishuNotified = card && webhook ? await sendFeishuAlarmCard(webhook, card as never) : false;
  return c.json({
    ok: true,
    dryRun: false,
    sinceHourUtc,
    scannedZones: rows.length,
    created: ids.length,
    ids,
    feishuNotified,
    proposals: drafts,
  });
});

proposals.get("/sync-jobs", async (c) => {
  c.header("Cache-Control", "no-store");
  const existing = await listSyncJobs(c.env.DB);
  if (existing.length === 0) {
    return c.json({ ok: true, jobs: BUILTIN_SYNC_JOBS });
  }
  return c.json({ ok: true, jobs: existing });
});
