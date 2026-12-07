/**
 * routes/alarm-rules.ts —— #929/#954 指标告警规则管理端点（挂 /api/admin/alarm-rules）。
 *
 * 端点：
 * - GET    /           列出所有规则（含启用/停用状态）
 * - PUT    /:id        创建或更新规则（校验阈值范围与冷却下限）
 * - DELETE /:id        删除规则（幂等）
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { deleteAlarmRule, listEnabledAlarmRules, upsertAlarmRule } from "../lib/alarm-rules-store";
import type { AlarmRule } from "../lib/alarm-rules";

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
  })
  .superRefine((data, ctx) => {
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
  });

const SAFE_RULE_ID = /^[A-Za-z0-9:_-]{1,64}$/;

export const alarmRules = new Hono<{ Bindings: Env }>();

alarmRules.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const rules = await listEnabledAlarmRules(c.env.DB);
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
  const rule: AlarmRule = { id, ...parsed.data };
  await upsertAlarmRule(c.env.DB, rule);
  return c.json({ ok: true, rule });
});

alarmRules.delete("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.req.param("id");
  if (!SAFE_RULE_ID.test(id)) return c.json({ ok: false, status: 400, error: "invalid rule id" }, 400);
  await deleteAlarmRule(c.env.DB, id);
  return c.json({ ok: true, deleted: id });
});
