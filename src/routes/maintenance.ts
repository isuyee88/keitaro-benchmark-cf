// routes/maintenance.ts —— #67/#530 Maintenance 独立后端（只读边界）。
// 破坏性统计删除已下线（530-security-boundary-review）；废弃假统计写入端点 POST /simulate 已按 #669 清理移除
// （真实模拟走 /api/admin/simulate，见 routes/simulate.ts）。
import { Hono } from "hono";

import type { Env } from "../types";

export const maintenance = new Hono<{ Bindings: Env }>();

/** AE 统计不可逐条删除（AE 只支持整 window 采样聚合，无逐行 delete）。 */
export const AE_LIMITS = {
  perRowDelete: false,
  note: "Analytics Engine supports windowed sampling aggregation only; it has no per-row delete.",
} as const;

/** 可清理的 D1 统计表：删除功能已禁用，恒为空。 */
export const D1_CLEARABLE: readonly string[] = [];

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
