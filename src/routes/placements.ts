/**
 * routes/placements.ts —— #1554 媒体位（Site ID）行为统计、动态止损规则与审计日志管理 API。
 * 挂载在 /api/admin/placements 下（受 requireAdmin 保护）。
 */
import { Hono } from "hono";
import { z } from "zod";
import { AD_PLATFORMS } from "../../shared/ad-platforms";
import type { Env } from "../types";
import {
  DEFAULT_PLACEMENT_RULE,
  computeCampaignLpCtrBaseline,
  evaluatePlacementRule,
  getEffectivePlacementRule,
  listPlacementAuditLogs,
  listPlacementRules,
  listPlacementStats,
  loadEffectivePlacementRuleResolver,
  runPlacementStopLossCron,
  unblockPlacement,
  upsertPlacementRule,
} from "../lib/placement-stop-loss";

export const placements = new Hono<{ Bindings: Env }>();

const ruleBodySchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["dry_run", "semi_auto", "auto"]).default("dry_run"),
  l1MinClicks: z.number().int().min(1).max(100_000).default(DEFAULT_PLACEMENT_RULE.l1MinClicks),
  l1MaxAvgDwellMs: z.number().min(0).max(600_000).default(DEFAULT_PLACEMENT_RULE.l1MaxAvgDwellMs),
  l1MinInteractiveRate: z.number().min(0).max(1).default(DEFAULT_PLACEMENT_RULE.l1MinInteractiveRate),
  l1RequireZeroLpCtr: z.boolean().default(DEFAULT_PLACEMENT_RULE.l1RequireZeroLpCtr),
  l2MinClicks: z.number().int().min(1).max(100_000).default(DEFAULT_PLACEMENT_RULE.l2MinClicks),
  l2MinScrollRate: z.number().min(0).max(1).default(DEFAULT_PLACEMENT_RULE.l2MinScrollRate),
  l2LpCtrRatioBelowAvg: z.number().min(0).max(1).default(DEFAULT_PLACEMENT_RULE.l2LpCtrRatioBelowAvg),
  l2Action: z.enum(["lower_bid", "blacklist"]).default(DEFAULT_PLACEMENT_RULE.l2Action),
  l3PayoutMultiplier: z.number().min(0.1).max(10).default(DEFAULT_PLACEMENT_RULE.l3PayoutMultiplier),
  l3DefaultPayout: z.number().min(0).max(10_000).default(DEFAULT_PLACEMENT_RULE.l3DefaultPayout),
  l3MinAgeHours: z.number().min(0).max(720).optional(),
  cooldownMs: z
    .number()
    .int()
    .min(0)
    .max(7 * 86_400_000)
    .default(DEFAULT_PLACEMENT_RULE.cooldownMs),
  platform: z.enum(AD_PLATFORMS).default(""),
});

placements.get("/stats", async (c) => {
  c.header("Cache-Control", "no-store");
  const campaignId = c.req.query("campaignId") || undefined;
  const status = c.req.query("status") || undefined;
  const limitRaw = Number(c.req.query("limit") || "100");
  const items = await listPlacementStats(c.env.DB, {
    campaignId,
    status,
    limit: Number.isFinite(limitRaw) ? limitRaw : 100,
  });
  return c.json({ ok: true, items });
});

placements.get("/rules", async (c) => {
  c.header("Cache-Control", "no-store");
  const items = await listPlacementRules(c.env.DB);
  return c.json({ ok: true, defaults: DEFAULT_PLACEMENT_RULE, items });
});

placements.put("/rules/:campaignId", async (c) => {
  c.header("Cache-Control", "no-store");
  const campaignId = c.req.param("campaignId").trim();
  if (!campaignId || campaignId.length > 64) {
    return c.json({ ok: false, error: "invalid_campaign_id" }, 400);
  }
  const parsed = ruleBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_rule_payload" }, 400);
  }
  // #1791 A5.2: 旧客户端缺省 l3MinAgeHours 时保留已存值，显式 0 可写回 0，负数已被 schema 拒绝。
  let l3MinAgeHours = parsed.data.l3MinAgeHours;
  if (l3MinAgeHours === undefined) {
    const existing = await getEffectivePlacementRule(c.env.DB, campaignId);
    l3MinAgeHours = existing.l3MinAgeHours ?? DEFAULT_PLACEMENT_RULE.l3MinAgeHours ?? 0;
  }
  const rule = { campaignId, ...parsed.data, l3MinAgeHours };
  await upsertPlacementRule(c.env.DB, rule);
  return c.json({ ok: true, rule });
});

async function evaluateDryRun(db: Env["DB"], campaignId?: string) {
  const stats = await listPlacementStats(db, { campaignId, limit: 500 });
  const baselines = computeCampaignLpCtrBaseline(stats);
  const resolveRule = await loadEffectivePlacementRuleResolver(db);
  const matches = [];
  for (const s of stats) {
    const m = evaluatePlacementRule(s, baselines.get(s.campaignId) ?? 0, resolveRule(s.campaignId));
    if (m) matches.push(m);
  }
  return { ok: true as const, dryRunMode: true as const, evaluated: stats.length, matches };
}

placements.get("/evaluate", async (c) => {
  c.header("Cache-Control", "no-store");
  const scopedCampaignId = c.req.query("campaignId")?.trim() || undefined;
  return c.json(await evaluateDryRun(c.env.DB, scopedCampaignId));
});

placements.post("/evaluate", async (c) => {
  c.header("Cache-Control", "no-store");
  const body = (await c.req.json().catch(() => ({}))) as { campaignId?: string; persist?: boolean };
  const scopedCampaignId = typeof body.campaignId === "string" ? body.campaignId.trim() || undefined : undefined;
  if (body.persist === true) {
    const summary = await runPlacementStopLossCron(c.env, Date.now(), fetch, { campaignId: scopedCampaignId });
    return c.json({ ok: true, dryRunMode: false, ...summary });
  }
  return c.json(await evaluateDryRun(c.env.DB, scopedCampaignId));
});

placements.get("/audit", async (c) => {
  c.header("Cache-Control", "no-store");
  const campaignId = c.req.query("campaignId") || undefined;
  const siteId = c.req.query("siteId") || undefined;
  const limitRaw = Number(c.req.query("limit") || "100");
  const items = await listPlacementAuditLogs(c.env.DB, {
    campaignId,
    siteId,
    limit: Number.isFinite(limitRaw) ? limitRaw : 100,
  });
  return c.json({ ok: true, items });
});

const unblockBodySchema = z.object({
  campaignId: z.string().trim().min(1).max(64),
  siteId: z.string().trim().min(1).max(128),
  reason: z.string().trim().max(256).optional(),
});

placements.post("/unblock", async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = unblockBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_unblock_payload" }, 400);
  }
  const ok = await unblockPlacement(c.env.DB, parsed.data);
  if (!ok) {
    return c.json({ ok: false, error: "placement_not_found" }, 404);
  }
  return c.json({ ok: true, campaignId: parsed.data.campaignId, siteId: parsed.data.siteId, status: "active" });
});
