// routes/maintenance.ts —— #67 Maintenance 独立后端（安全可测部分）。
// 破坏性删除需用户授权 + 输入确认短语；默认不执行、不碰远端、AE 不可逐条删。
// 审计复用 admin_logs（category='maintenance'），不新增迁移。
import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "../types";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { writeClickDataPoint, type ClickAnalyticsRow } from "../lib/ae";

export const maintenance = new Hono<{ Bindings: Env }>();

/** AE 统计不可逐条删除（AE 只支持整 window 采样聚合，无逐行 delete）。 */
export const AE_LIMITS = {
  perRowDelete: false,
  note: "Analytics Engine supports windowed sampling aggregation only; it has no per-row delete.",
} as const;

/** D1 端可清理的统计表（仅示例边界，删除执行须 apply 标志）。 */
export const D1_CLEARABLE = ["click_stats_hourly"] as const;

const deleteScope = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  objects: z.array(z.enum(["clicks", "conversions", "reports", "rollup"])).min(1),
});

const simulateSchema = z.object({
  campaignId: z.string().trim().min(1).max(64),
  clicks: z.number().int().min(1).max(500),
  tag: z.string().trim().min(1).max(32).default("manual"),
});

/**
 * @deprecated 旧 #67 假统计写入器：只写 AE 行，不执行点击决策、不认 IP/UA。
 * 管理端 Simulate traffic 已改用 /api/admin/simulate（dry-run 决策模拟，见 routes/simulate.ts）；
 * 本端点仅保留给历史调用方，后续清理时删除。
 */
function buildSimulatedRow(campaignId: string, clickId: string, tag: string, ts: string): ClickAnalyticsRow {
  return {
    campaignId,
    clickId,
    offerId: "0",
    flowId: "0",
    landingId: "0",
    sourceId: "0",
    subId: "",
    country: "XX",
    device: "desktop",
    os: "sim",
    browser: "sim",
    isBot: "0",
    referrer: "simulate",
    ts,
    isUnique: 1,
    cost: 0,
    revenue: 0,
    context: { sim: "true", testTag: tag },
  };
}

maintenance.post("/simulate", async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = simulateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "invalid simulate payload" }, 400);
  if (!c.env.CLICK_AE) return c.json({ ok: false, status: 501, error: "CLICK_AE binding not configured" }, 501);
  const { campaignId, clicks, tag } = parsed.data;
  const ts = new Date().toISOString();
  const made: string[] = [];
  for (let i = 0; i < clicks; i++) {
    const clickId = `sim-${tag}-${i + 1}-${Math.random().toString(36).slice(2, 8)}`;
    writeClickDataPoint(c.env.CLICK_AE, buildSimulatedRow(campaignId, clickId, tag, ts));
    made.push(clickId);
  }
  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "maintenance",
      action: "simulate",
      entityType: "campaign",
      entityId: campaignId,
      metadata: JSON.stringify({ clicks, tag }),
    },
  ]);
  return c.json({ ok: true, simulated: clicks, campaignId, tag, marker: "sim", clickIds: made });
});

/** 只读边界：哪些能删、哪些不能、处置与备份提示。满足「明确 AE 边界与处置方案」。 */
maintenance.get("/limits", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({
    ok: true,
    ae: AE_LIMITS,
    d1Clearable: [...D1_CLEARABLE],
    backupHint: "Run a d1 export (full DB backup) before any destructive statistics clear.",
    adivce: "AE statistics cannot be deleted per-row; only D1 click_stats_hourly rows can be cleared.",
  });
});

/**
 * Delete statistics：需确认短语 + 授权标记。默认 applied:false（不执行）。
 * - 未确认短语 → 400。
 * - 仅覆盖 AE 对象（clicks/conversions/reports）→ no-op 提示 AE 边界。
 * - 覆盖 D1 统计但无 apply:true → 返回将执行范围，不实际删除（审计仍记录）。
 * 真实远端执行由用户明确授权后进行；本端点默认拒绝不可逆删除。
 */
maintenance.post("/delete-stats", async (c) => {
  c.header("Cache-Control", "no-store");
  const raw = (await c.req.json().catch(() => null)) as (Record<string, unknown> & { objects?: string[] }) | null;
  const parsed = deleteScope.safeParse(raw);
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "invalid scope payload" }, 400);
  const confirm = raw?.confirm;
  const apply = raw?.apply === true;
  if (confirm !== "DELETE") {
    return c.json({ ok: false, status: 400, error: 'must pass confirm: "DELETE"' }, 400);
  }

  const onlyAe = parsed.data.objects.every((o) => o === "clicks" || o === "conversions" || o === "reports");
  const d1Scope = parsed.data.objects.some((o) => o === "rollup");

  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "maintenance",
      action: "delete-stats",
      entityType: "global",
      entityId: "ALL",
      metadata: JSON.stringify({
        from: parsed.data.from ?? null,
        to: parsed.data.to ?? null,
        objects: parsed.data.objects,
        applied: apply,
      }),
    },
  ]);

  if (onlyAe) {
    return c.json({
      ok: true,
      applied: false,
      advisory: "AE has no per-row delete; run the full d1 export before any clear and use windowed retention instead.",
      audited: true,
    });
  }

  if (!apply) {
    return c.json({
      ok: true,
      applied: false,
      scope: { from: parsed.data.from ?? null, to: parsed.data.to ?? null, objects: parsed.data.objects },
      addressesD1: D1_CLEARABLE,
      note: "Refusing to execute without apply:true. Run d1 export backup first; audit recorded.",
      audited: true,
    });
  }

  // 用户显式授权后：仅清 D1 统计（expand-only 约定，不影响 AE 与点击原始链）。
  if (d1Scope) {
    await c.env.DB.prepare("DELETE FROM click_stats_hourly WHERE 1=1").run();
  }
  return c.json({ ok: true, applied: true, cleared: d1Scope ? [...D1_CLEARABLE] : [], audited: true });
});
