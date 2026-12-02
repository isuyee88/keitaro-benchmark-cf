// routes/maintenance.ts —— #67/#530 Maintenance 独立后端（安全可测部分）。
// 破坏性统计删除已下线（530-security-boundary-review）：不再挂载可执行的删除端点；
// AE 不可逐条删；simulate 仅保留历史调用方（@deprecated，写 fake AE，非点击决策）。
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

/** 可清理的 D1 统计表：删除功能已禁用，恒为空。 */
export const D1_CLEARABLE: readonly string[] = [];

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

/**
 * 只读边界：哪些能删、哪些不能、处置与备份提示。删除功能已禁用，d1Clearable 恒为空。
 * #530 删除策略书面裁决（2026-11-30）：破坏性统计删除不下线端点、不提供 UI 入口；
 * AE 无逐行 delete（只能整 window 采样聚合），因此统计保留按留存策略自然过期。
 * `adivce` 为历史拼写错误字段，为兼容既有调用方原样保留；`advice` 为其正确拼写披露。
 */
maintenance.get("/limits", (c) => {
  c.header("Cache-Control", "no-store");
  const advice =
    "AE statistics cannot be deleted per-row; destructive statistics deletion is disabled, so D1 statistics are retained.";
  return c.json({
    ok: true,
    ae: AE_LIMITS,
    d1Clearable: [...D1_CLEARABLE],
    backupHint: "Statistics deletion is disabled in this deployment; no D1 statistics clear endpoint is exposed.",
    // 兼容字段：早期契约把 advice 误拼为 adivce；保留两者，新消费者应读取 advice。
    adivce: advice,
    advice,
  });
});
