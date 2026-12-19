/**
 * routes/alarm-rules.ts —— #929/#954 + #1185 D4 F4 指标告警规则管理端点（挂 /api/admin/alarm-rules）。
 *
 * 端点：
 * - GET    /           列出全部规则（含停用；seed 默认规则 enabled=0 因此可见并可在此启用）
 * - PUT    /:id        创建或更新规则（校验阈值/冷却/作用域；campaign|offer 目标须存在且未归档，或 '*'）
 * - DELETE /:id        删除规则（幂等）
 *
 * 作用域：scopeType 缺省 account（兼容旧客户端）；campaign 需 campaignId（或 '*'），offer 需 offerId（或 '*'）；
 * capHit 仅支持 account（legacy）与 offer，campaign 作用域 capHit 返回 400。规则变更写 admin_logs 审计。
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { adminClaimsOf } from "../lib/auth";
import { writeAuditLogs } from "../lib/admin-logs";
import { ALARM_WILDCARD, type AlarmRule } from "../lib/alarm-rules";
import {
  alarmScopeTargetExists,
  deleteAlarmRule,
  getAlarmRule,
  listAllAlarmRules,
  upsertAlarmRule,
} from "../lib/alarm-rules-store";

const SAFE_RULE_ID = /^[A-Za-z0-9:_-]{1,64}$/;
/** 作用域目标：具体 id 或通配 '*'。 */
const SAFE_SCOPE_TARGET = /^(?:\*|[A-Za-z0-9:_-]{1,64})$/;

type IssueSink = {
  addIssue(issue: { code: "custom"; path: Array<string | number>; message: string }): void;
};

function addMetricIssues(
  data: { metric: string; roiBelow?: number; conversionDropRate?: number; capRatio?: number },
  ctx: IssueSink,
) {
  if (data.metric === "roi" && data.roiBelow === undefined) {
    ctx.addIssue({ code: "custom", path: ["roiBelow"], message: "roiBelow is required for roi metric" });
  }
  if (data.metric === "conversionDrop" && data.conversionDropRate === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["conversionDropRate"],
      message: "conversionDropRate is required for conversionDrop metric",
    });
  }
  if (data.metric === "capHit" && data.capRatio === undefined) {
    ctx.addIssue({ code: "custom", path: ["capRatio"], message: "capRatio is required for capHit metric" });
  }
}

function addScopeIssues(
  data: { scopeType: string; metric: string; campaignId?: string; offerId?: string },
  ctx: IssueSink,
) {
  if (data.scopeType === "account") {
    if (data.campaignId !== undefined)
      ctx.addIssue({ code: "custom", path: ["campaignId"], message: "campaignId is only allowed for campaign scope" });
    if (data.offerId !== undefined)
      ctx.addIssue({ code: "custom", path: ["offerId"], message: "offerId is only allowed for offer scope" });
    return;
  }
  if (data.scopeType === "campaign") {
    if (!data.campaignId)
      ctx.addIssue({ code: "custom", path: ["campaignId"], message: "campaignId is required for campaign scope" });
    if (data.offerId !== undefined)
      ctx.addIssue({ code: "custom", path: ["offerId"], message: "offerId is only allowed for offer scope" });
    if (data.metric === "capHit")
      ctx.addIssue({ code: "custom", path: ["metric"], message: "capHit is not supported for campaign scope" });
    return;
  }
  if (!data.offerId)
    ctx.addIssue({ code: "custom", path: ["offerId"], message: "offerId is required for offer scope" });
  if (data.campaignId !== undefined)
    ctx.addIssue({ code: "custom", path: ["campaignId"], message: "campaignId is only allowed for campaign scope" });
}

const ruleBodySchema = z
  .object({
    metric: z.enum(["roi", "conversionDrop", "capHit"]),
    channel: z.enum(["feishu", "console"]).default("feishu"),
    roiBelow: z.number().min(-1000).max(10000).optional(),
    conversionDropRate: z.number().min(0.05).max(1).optional(),
    capRatio: z.number().min(0.1).max(1).optional(),
    cooldownMs: z
      .number()
      .int()
      .min(60_000)
      .max(7 * 86_400_000)
      .default(3_600_000),
    scopeType: z.enum(["account", "campaign", "offer"]).default("account"),
    campaignId: z.string().trim().min(1).max(64).regex(SAFE_SCOPE_TARGET, "invalid campaign target").optional(),
    offerId: z.string().trim().min(1).max(64).regex(SAFE_SCOPE_TARGET, "invalid offer target").optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    addMetricIssues(data, ctx);
    addScopeIssues(data, ctx);
  });

type RuleBody = z.infer<typeof ruleBodySchema>;

function buildRule(id: string, body: RuleBody, enabled: boolean): AlarmRule {
  const rule: AlarmRule = {
    id,
    metric: body.metric,
    channel: body.channel,
    cooldownMs: body.cooldownMs,
    scopeType: body.scopeType,
    enabled,
  };
  if (body.metric === "roi" && body.roiBelow !== undefined) rule.roiBelow = body.roiBelow;
  if (body.metric === "conversionDrop" && body.conversionDropRate !== undefined)
    rule.conversionDropRate = body.conversionDropRate;
  if (body.metric === "capHit" && body.capRatio !== undefined) rule.capRatio = body.capRatio;
  if (body.scopeType === "campaign" && body.campaignId) rule.campaignId = body.campaignId;
  if (body.scopeType === "offer" && body.offerId) rule.offerId = body.offerId;
  return rule;
}

/** 具体作用域目标（非 '*'）必须存在且未归档；返回首个问题或 null。 */
async function scopeTargetIssue(db: Env["DB"], body: RuleBody): Promise<{ path: string[]; message: string } | null> {
  if (body.scopeType === "account") return null;
  const targetId = body.scopeType === "campaign" ? body.campaignId : body.offerId;
  if (!targetId || targetId === ALARM_WILDCARD) return null;
  const exists = await alarmScopeTargetExists(db, body.scopeType, targetId);
  if (exists) return null;
  return {
    path: [body.scopeType === "campaign" ? "campaignId" : "offerId"],
    message: "scope target does not exist or is archived",
  };
}

function auditRule(rule: AlarmRule) {
  return {
    metric: rule.metric,
    channel: rule.channel,
    roiBelow: rule.roiBelow ?? null,
    conversionDropRate: rule.conversionDropRate ?? null,
    capRatio: rule.capRatio ?? null,
    cooldownMs: rule.cooldownMs,
    scopeType: rule.scopeType ?? "account",
    campaignId: rule.campaignId ?? null,
    offerId: rule.offerId ?? null,
    enabled: rule.enabled !== false,
  };
}

export const alarmRules = new Hono<{ Bindings: Env }>();

alarmRules.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  // 返回全部规则（含停用），seed 默认规则 enabled=0 必须对管理端可见、可启用。
  const rules = await listAllAlarmRules(c.env.DB);
  return c.json({ ok: true, rules });
});

alarmRules.put("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.req.param("id");
  if (!SAFE_RULE_ID.test(id)) return c.json({ ok: false, status: 400, error: "invalid rule id" }, 400);
  const raw = await c.req.json().catch(() => null);
  const parsed = ruleBodySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, status: 400, error: "invalid alarm rule", issues: parsed.error.issues }, 400);
  }
  const body = parsed.data;
  const targetIssue = await scopeTargetIssue(c.env.DB, body);
  if (targetIssue) {
    return c.json(
      { ok: false, status: 400, error: "invalid alarm rule", issues: [{ code: "custom", ...targetIssue }] },
      400,
    );
  }
  const existing = await getAlarmRule(c.env.DB, id);
  const enabled = body.enabled ?? existing?.enabled ?? true;
  const rule = buildRule(id, body, enabled);
  await upsertAlarmRule(c.env.DB, rule);
  const actor = adminClaimsOf(c)?.sub ?? "unknown";
  await writeAuditLogs(c, [
    {
      category: "alarm",
      entityType: "alarm_rule",
      entityId: id,
      action: existing ? "rule.updated" : "rule.created",
      method: "PUT",
      url: `/api/admin/alarm-rules/${id}`,
      status: 200,
      metadata: JSON.stringify({ actor, before: existing ? auditRule(existing) : null, after: auditRule(rule) }),
    },
  ]);
  return c.json({ ok: true, rule });
});

alarmRules.delete("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.req.param("id");
  if (!SAFE_RULE_ID.test(id)) return c.json({ ok: false, status: 400, error: "invalid rule id" }, 400);
  const existing = await getAlarmRule(c.env.DB, id);
  await deleteAlarmRule(c.env.DB, id);
  const actor = adminClaimsOf(c)?.sub ?? "unknown";
  await writeAuditLogs(c, [
    {
      category: "alarm",
      entityType: "alarm_rule",
      entityId: id,
      action: "rule.deleted",
      method: "DELETE",
      url: `/api/admin/alarm-rules/${id}`,
      status: 200,
      metadata: JSON.stringify({ actor, rule: existing ? auditRule(existing) : null }),
    },
  ]);
  return c.json({ ok: true, deleted: id });
});
