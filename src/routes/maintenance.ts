// routes/maintenance.ts —— #67/#530 Maintenance 独立后端（只读边界 + #1185 受控保留清理）。
// 破坏性统计删除已下线（530-security-boundary-review）；废弃假统计写入端点 POST /simulate 已按 #669 清理移除
// （真实模拟走 /api/admin/simulate，见 routes/simulate.ts）。
// #1185：/delete-stats 仍为 404、D1_CLEARABLE 仍为空；物理保留清理是**独立**的受控端点
// POST /retention/purge（默认 dry-run；apply 需 RETENTION_PURGE_MODE=apply + administrator +
// approvalRef + confirm:"PURGE"；默认 off，cron 绝不自动删除）。
import { Hono, type Context } from "hono";

import type { Env } from "../types";
import { adminClaimsOf } from "../lib/auth";
import { backfillConversionDimensions } from "../lib/conversion-dimensions-backfill";
import { clickAeDataset, clickAeTable } from "../lib/ae-dataset";
import { queryReport } from "../lib/report";
import { auditRetentionDryRun, retentionPurgeModeFromEnv, type RetentionPurgeEnv } from "../lib/retention";
import { purgeRetention, RetentionPurgeError, type RetentionPurgeOptions } from "../lib/retention-purge";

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
    // #1185：保留期物理清理是独立的受控通道（默认 off），不改变 delete-stats 404 / d1Clearable=[] 边界。
    retentionPurge: {
      endpoint: "POST /api/admin/maintenance/retention/purge",
      defaultMode: "off",
      effectiveMode: retentionPurgeModeFromEnv(c.env as RetentionPurgeEnv),
      dryRunDefault: true,
      applyRequires: ["RETENTION_PURGE_MODE=apply", "administrator role", "non-empty approvalRef", 'confirm:"PURGE"'],
    },
    // 兼容字段：早期契约把 advice 误拼为 adivce；保留两者，新消费者应读取 advice。
    adivce: advice,
    advice,
  });
});

/**
 * 手动修复存量转化维度：从 Analytics Engine 反查点击维度并回填 conversions 空值列。
 * body: { limit?: number; conversionId?: string; ignoreRetired?: boolean }
 * （limit 默认 25，上限 200；ignoreRetired=true 时无视 conversion_backfill_state 重新扫描，
 *  用于补齐此前已被 retire 的 click 上新增的维度列 site/mobile_operator）。
 */
maintenance.post("/backfill-conversion-dimensions", async (c) => {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  if (!c.env.ANALYTICS_SQL) return c.json({ ok: false, status: 503, error: "analytics binding unavailable" }, 503);
  let limit: number | undefined;
  let conversionId: string | undefined;
  let ignoreRetired: boolean | undefined;
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      limit?: unknown;
      conversionId?: unknown;
      ignoreRetired?: unknown;
    };
    if (body.limit !== undefined) {
      const n = Number(body.limit);
      limit = Number.isFinite(n) ? Math.trunc(n) : undefined;
    }
    if (typeof body.conversionId === "string" && body.conversionId.trim()) conversionId = body.conversionId.trim();
    if (typeof body.ignoreRetired === "boolean") ignoreRetired = body.ignoreRetired;
  } catch {
    /* keep defaults */
  }
  try {
    const stats = await backfillConversionDimensions(c.env, { limit, conversionId, ignoreRetired });
    return c.json({ ok: true, ...stats });
  } catch (e: unknown) {
    // 真实 AE SQL / D1 异常透出给管理端诊断（不吞 500）。
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "backfill failed" }, 502);
  }
});

/**
 * 性能诊断只读端点：返回最近 N 条点击的原始 worker 耗时样本（double7=bridgeTimeMs）、
 * HTTP 状态（double11）、Bot 评分（double12）、落地页/渠道/国家 与上下文 JSON（缓存/回源/状态档）。
 * 用于排查 P50/P95 慢点（缓存未命中回源 D1、exact 档、Bot 等）。
 */
maintenance.get("/click-samples", async (c) => {
  if (!c.env.ANALYTICS_SQL) return c.json({ ok: false, status: 503, error: "analytics binding unavailable" }, 503);
  const rawLimit = Number(c.req.query("limit") || "100");
  const limit = Math.min(200, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100));
  const since = c.req.query("since") ?? new Date(Date.now() - 24 * 3600_000).toISOString();
  c.header("Cache-Control", "no-store");
  const rows = await queryReport<Record<string, unknown>>(c.env.ANALYTICS_SQL, {
    sql: `SELECT
            blob1 AS clickId,
            blob2 AS offerId,
            blob4 AS landingId,
            blob5 AS sourceId,
            blob6 AS country,
            blob12 AS ts,
            double7 AS workerMs,
            double11 AS httpStatus,
            double12 AS botScore,
            blob20 AS ctx
          FROM ${clickAeTable(clickAeDataset(c.env.ENVIRONMENT))}
          WHERE timestamp >= $since
          ORDER BY timestamp DESC
          LIMIT ${limit}`,
    params: { since },
  });
  const samples = (rows ?? []).map((r) => ({
    clickId: r.clickId == null ? "" : String(r.clickId),
    offerId: r.offerId == null ? null : String(r.offerId),
    landingId: r.landingId == null ? null : String(r.landingId),
    sourceId: r.sourceId == null ? null : String(r.sourceId),
    country: r.country == null ? null : String(r.country),
    ts: r.ts == null ? null : String(r.ts),
    workerMs: Number(r.workerMs) || 0,
    httpStatus: Number(r.httpStatus) || 0,
    botScore: Number(r.botScore) || 0,
    ctx: parseCtx(r.ctx),
  }));
  return c.json({ ok: true, since, limit, samples });
});

/**
 * #1198 P0-7 / F4：只读保留期审计（零删除风险，不自动在 cron 删数据）。
 * 调用 `auditRetentionDryRun` 返回高增长 D1 表的过期行数预览。
 */
maintenance.get("/retention", async (c) => {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  c.header("Cache-Control", "no-store");
  try {
    const report = await auditRetentionDryRun(c.env.DB);
    return c.json({ ok: true, dryRun: true, ...report });
  } catch {
    return c.json({ ok: false, status: 502, error: "retention audit failed" }, 502);
  }
});

/** #1185 D5/D12：受控保留期物理清理。默认 dry-run；apply 需全部门禁（库层同样强制）。 */
maintenance.post("/retention/purge", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const claims = retentionPurgeAdminClaims(c);
  if (!claims) return forbiddenAdmin(c);
  const body = await readPurgeBody(c);
  if (!body) return c.json({ ok: false, status: 400, error: "invalid JSON body", code: "invalid_body" }, 400);
  const invalid = validatePurgeBody(body);
  if (invalid) return c.json({ ok: false, status: 400, error: invalid.message, code: invalid.code }, 400);
  if (body.mode !== undefined && body.mode !== "dry_run" && body.mode !== "apply") {
    return c.json({ ok: false, status: 400, error: 'mode must be "dry_run" or "apply"', code: "invalid_mode" }, 400);
  }
  try {
    return c.json(await purgeRetention(c.env.DB, buildPurgeOptions(body, c, claims.sub || "unknown")));
  } catch (e) {
    return purgeErrorResponse(c, e);
  }
});

type MaintenanceContext = Context<{ Bindings: Env }>;

/** #1185：物理清理只允许 administrator（维护写成员/只读成员一律拒绝；旧 token 无 role 视为 administrator）。 */
function retentionPurgeAdminClaims(c: MaintenanceContext) {
  const claims = adminClaimsOf(c);
  return claims && (claims.role ?? "administrator") === "administrator" ? claims : null;
}

function forbiddenAdmin(c: MaintenanceContext) {
  return c.json(
    { ok: false, status: 403, error: "forbidden: administrator role required", code: "admin_required" },
    403,
  );
}

/** 解析 JSON body：空 body 视为 {}；非法 JSON / 非对象返回 null（400）。 */
async function readPurgeBody(c: MaintenanceContext): Promise<Record<string, unknown> | null> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function buildPurgeOptions(
  body: Record<string, unknown>,
  c: MaintenanceContext,
  requestedBy: string,
): RetentionPurgeOptions {
  return {
    mode: body.mode === "apply" ? "apply" : "dry_run",
    approvalRef: typeof body.approvalRef === "string" ? body.approvalRef : undefined,
    confirm: typeof body.confirm === "string" ? body.confirm : undefined,
    tables: Array.isArray(body.tables) ? (body.tables as string[]) : undefined,
    batchSize: typeof body.batchSize === "number" ? body.batchSize : undefined,
    maxBatches: typeof body.maxBatches === "number" ? body.maxBatches : undefined,
    maxDurationMs: typeof body.maxDurationMs === "number" ? body.maxDurationMs : undefined,
    env: c.env as RetentionPurgeEnv,
    requestedBy,
    trigger: "api",
  };
}

function purgeErrorResponse(c: MaintenanceContext, e: unknown) {
  if (!(e instanceof RetentionPurgeError))
    return c.json({ ok: false, status: 502, error: "retention purge failed", code: "purge_failed" }, 502);
  const status = e.code === "purge_disabled" ? 403 : 400;
  return c.json({ ok: false, status, error: e.message, code: e.code }, status);
}

function validatePurgeBody(body: Record<string, unknown>): { code: string; message: string } | null {
  const stringFields = ["approvalRef", "confirm"] as const;
  for (const field of stringFields) {
    if (body[field] !== undefined && typeof body[field] !== "string")
      return { code: "invalid_option", message: `${field} must be a string` };
  }
  const numberFields = ["batchSize", "maxBatches", "maxDurationMs"] as const;
  for (const field of numberFields) {
    if (body[field] !== undefined && (typeof body[field] !== "number" || !Number.isFinite(body[field] as number)))
      return { code: "invalid_option", message: `${field} must be a finite number` };
  }
  if (body.tables !== undefined) {
    if (!Array.isArray(body.tables) || body.tables.some((t) => typeof t !== "string"))
      return { code: "invalid_table", message: "tables must be an array of allowlisted table names" };
  }
  return null;
}

function parseCtx(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}
