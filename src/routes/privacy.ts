// routes/privacy.ts —— #1198 P0-7 数据主体权利（DSAR：删除/匿名化 + 可携带导出）。
// 仅限 administrator 调用（auth.ts 全局 requireAdmin + 路由内角色复核）。
// 只操作 D1 可变更表（conversion_click_context / conversion_context_jobs / conversions 冗余维度列），
// 绝不触碰有 immutable 触发器的表（如 landing_publication_guard_snapshots / runtime_*_versions）。
import { Hono, type Context } from "hono";
import { z } from "zod";

import type { Env } from "../types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import { adminClaimsOf } from "../lib/auth";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";

export const privacy = new Hono<{ Bindings: Env }>();

const CLICK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const VISITOR_KEY_PATTERN = /^[a-f0-9]{64}$/i;
const AE_RETENTION_NOTE =
  "Analytics Engine is append-only and cannot delete historical datapoints per row; AE data expires by platform retention.";

const erasureSchema = z
  .object({
    clickId: z.string().trim().min(1).max(128).optional(),
    visitorKey: z.string().trim().regex(VISITOR_KEY_PATTERN, "visitorKey must be a 64-char hex SHA-256").optional(),
    dryRun: z.boolean().default(true),
    confirm: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.clickId || v.visitorKey), {
    message: "clickId or visitorKey is required",
  });

/**
 * 解析 click_id / sub_id 引用：
 * - 若是 26 位 Crockford Base32 出站引用，尝试解码为 UUID；同时保留原值作为候选（unified clickId 场景）。
 */
export function resolveClickIdCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed || !CLICK_ID_PATTERN.test(trimmed)) return [];
  const decoded = decodeOutboundSubIdToUuid(trimmed);
  return decoded && decoded !== trimmed ? [trimmed, decoded] : [trimmed];
}

function redactSecretFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecretFields);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = /secret|token|password|api_?key|postback_key|signature|pepper|jwt/i.test(key)
      ? "[REDACTED]"
      : redactSecretFields(item);
  }
  return out;
}

function safeParseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function requireAdministrator(c: Context<{ Bindings: Env }>): string | null {
  const claims = adminClaimsOf(c);
  if (!claims) return null;
  const role = claims.role ?? "administrator";
  if (role !== "administrator") return null;
  return claims.sub || "administrator";
}

interface ErasureCounts {
  conversion_click_context: number;
  conversion_context_jobs: number;
  conversions_anonymized: number;
}

function buildClickContextFilter(
  clickCandidates: string[],
  visitorKey?: string,
): { whereSql: string; params: string[] } | null {
  const clauses: string[] = [];
  const params: string[] = [];
  if (clickCandidates.length > 0) {
    const placeholders = clickCandidates.map(() => "?").join(",");
    clauses.push(`click_id IN (${placeholders})`);
    params.push(...clickCandidates);
  }
  if (visitorKey) {
    clauses.push(`json_extract(client_json, '$.visitorKey') = ?`);
    params.push(visitorKey.toLowerCase());
  }
  if (clauses.length === 0) return null;
  return { whereSql: clauses.join(" OR "), params };
}

async function countErasureTargets(
  db: Env["DB"],
  clickCandidates: string[],
  visitorKey?: string,
): Promise<ErasureCounts> {
  const ctxFilter = buildClickContextFilter(clickCandidates, visitorKey);
  const ctxPromise = ctxFilter
    ? queryOne<{ n: number }>(
        db,
        `SELECT COUNT(*) AS n FROM conversion_click_context WHERE ${ctxFilter.whereSql}`,
        ctxFilter.params,
      )
    : Promise.resolve(null);

  let jobsPromise: Promise<{ n: number } | null> = Promise.resolve(null);
  let convPromise: Promise<{ n: number } | null> = Promise.resolve(null);
  if (clickCandidates.length > 0) {
    const placeholders = clickCandidates.map(() => "?").join(",");
    jobsPromise = queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM conversion_context_jobs WHERE click_id IN (${placeholders})`,
      clickCandidates,
    );
    convPromise = queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM conversions WHERE click_id IN (${placeholders})`,
      clickCandidates,
    );
  }

  const [ctxRow, jobRow, convRow] = await Promise.all([ctxPromise, jobsPromise, convPromise]);
  return {
    conversion_click_context: Number(ctxRow?.n) || 0,
    conversion_context_jobs: Number(jobRow?.n) || 0,
    conversions_anonymized: Number(convRow?.n) || 0,
  };
}

async function executeErasureTargets(
  db: Env["DB"],
  clickCandidates: string[],
  visitorKey?: string,
): Promise<ErasureCounts> {
  let deletedContexts = 0;
  let deletedJobs = 0;
  let anonymizedConversions = 0;

  const ctxFilter = buildClickContextFilter(clickCandidates, visitorKey);
  if (ctxFilter) {
    const delCtx = await executeSql(
      db,
      `DELETE FROM conversion_click_context WHERE ${ctxFilter.whereSql}`,
      ctxFilter.params,
    );
    deletedContexts = delCtx.changes;
  }

  if (clickCandidates.length > 0) {
    const placeholders = clickCandidates.map(() => "?").join(",");
    const delJobs = await executeSql(
      db,
      `DELETE FROM conversion_context_jobs WHERE click_id IN (${placeholders})`,
      clickCandidates,
    );
    deletedJobs += delJobs.changes;

    // 匿名化 conversions 的冗余维度列（不触发 conversion_status_history，因为不改 status/conversion_type/status_raw）
    const updConv = await executeSql(
      db,
      `UPDATE conversions
         SET country = NULL, device = NULL, os = NULL, browser = NULL,
             sub_id_1 = NULL, sub_id_2 = NULL, sub_id_3 = NULL, sub_id_4 = NULL, sub_id_5 = NULL,
             mobile_operator = NULL, site = NULL
       WHERE click_id IN (${placeholders})`,
      clickCandidates,
    );
    anonymizedConversions += updConv.changes;
  }

  return {
    conversion_click_context: deletedContexts,
    conversion_context_jobs: deletedJobs,
    conversions_anonymized: anonymizedConversions,
  };
}

function parseErasureRequest(
  rawBody: unknown,
):
  | { ok: true; data: z.infer<typeof erasureSchema>; clickCandidates: string[] }
  | { ok: false; error: string; issues?: unknown } {
  const parsed = erasureSchema.safeParse(rawBody);
  if (!parsed.success) return { ok: false, error: "validation failed", issues: parsed.error.issues };
  if (!parsed.data.dryRun && parsed.data.confirm !== true) {
    return { ok: false, error: "confirmation required: set confirm=true when dryRun=false" };
  }
  const clickCandidates = parsed.data.clickId ? resolveClickIdCandidates(parsed.data.clickId) : [];
  if (parsed.data.clickId && clickCandidates.length === 0) {
    return { ok: false, error: "invalid clickId format" };
  }
  return { ok: true, data: parsed.data, clickCandidates };
}

function erasureLogEntry(
  actor: string,
  dryRun: boolean,
  clickId: string | undefined,
  normalizedVisitor: string | undefined,
  clickCandidates: string[],
  counts: ErasureCounts,
) {
  return {
    category: "privacy",
    entityType: clickId ? "click_id" : "visitor_key",
    entityId: clickId ?? normalizedVisitor,
    action: dryRun ? "erasure_dry_run" : "erasure_execute",
    status: 200,
    metadata: JSON.stringify({ actor, dryRun, clickCandidates, counts }),
  };
}

/**
 * POST /api/admin/privacy/erasure
 * body: { clickId?: string; visitorKey?: string; dryRun?: boolean (default true); confirm?: boolean }
 * - dryRun=true（默认）：仅统计受影响行数，不执行写操作。
 * - dryRun=false：必须显式传 `confirm: true`，否则 400 拒绝。
 */
privacy.post("/erasure", async (c) => {
  const actor = requireAdministrator(c);
  if (!actor) return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "invalid JSON body" }, 400);
  }
  const req = parseErasureRequest(rawBody);
  if (!req.ok)
    return c.json({ ok: false, status: 400, error: req.error, ...(req.issues ? { issues: req.issues } : {}) }, 400);

  const { clickId, visitorKey, dryRun } = req.data;
  const normalizedVisitor = visitorKey?.toLowerCase();
  const subject = {
    ...(clickId ? { clickId, resolvedClickIds: req.clickCandidates } : {}),
    ...(normalizedVisitor ? { visitorKey: normalizedVisitor } : {}),
  };

  try {
    const counts = dryRun
      ? await countErasureTargets(c.env.DB, req.clickCandidates, normalizedVisitor)
      : await executeErasureTargets(c.env.DB, req.clickCandidates, normalizedVisitor);

    await batchInsertAdminLogs(c.env.DB, [
      erasureLogEntry(actor, dryRun, clickId, normalizedVisitor, req.clickCandidates, counts),
    ]);

    return c.json({
      ok: true,
      dryRun,
      subject,
      ...(dryRun ? { affected: counts } : { deleted: counts }),
      note: AE_RETENTION_NOTE,
    });
  } catch (e: unknown) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "erasure failed" }, 502);
  }
});

/**
 * GET /api/admin/privacy/export?click_id=...
 * 按 click_id 导出可携带 JSON（脱敏密钥字段），并写入 admin_logs (category="privacy")。
 */
privacy.get("/export", async (c) => {
  const actor = requireAdministrator(c);
  if (!actor) return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);

  const rawClickId = c.req.query("click_id") ?? c.req.query("sub_id") ?? "";
  const candidates = resolveClickIdCandidates(rawClickId);
  if (candidates.length === 0) {
    return c.json({ ok: false, status: 400, error: "missing or invalid click_id" }, 400);
  }

  c.header("Cache-Control", "no-store");
  try {
    const placeholders = candidates.map(() => "?").join(",");
    const [contexts, jobs, conversionRows] = await Promise.all([
      queryAll<Record<string, unknown>>(
        c.env.DB,
        `SELECT campaign_id, click_id, schema_version, captured_at, expires_at, resolved_at, payload_hash,
                network_json, client_json, dimensions_json, sub_ids_json, raw_cf_status
           FROM conversion_click_context WHERE click_id IN (${placeholders})`,
        candidates,
      ),
      queryAll<Record<string, unknown>>(
        c.env.DB,
        `SELECT campaign_id, click_id, state, created_at, state_updated_at, attempts
           FROM conversion_context_jobs WHERE click_id IN (${placeholders})`,
        candidates,
      ),
      queryAll<Record<string, unknown>>(
        c.env.DB,
        `SELECT conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id, source_id,
                status, conversion_type, revenue, payout, cost, currency, created_at, click_datetime,
                country, device, os, browser, sub_id_1, sub_id_2, sub_id_3, sub_id_4, sub_id_5, mobile_operator, site
           FROM conversions WHERE click_id IN (${placeholders})`,
        candidates,
      ),
    ]);

    const clickContexts = contexts.map((row) => ({
      campaignId: row.campaign_id,
      clickId: row.click_id,
      schemaVersion: row.schema_version,
      capturedAt: row.captured_at,
      expiresAt: row.expires_at,
      resolvedAt: row.resolved_at,
      rawCfStatus: row.raw_cf_status,
      network: redactSecretFields(safeParseJson(row.network_json)),
      client: redactSecretFields(safeParseJson(row.client_json)),
      dimensions: redactSecretFields(safeParseJson(row.dimensions_json)),
      subIds: redactSecretFields(safeParseJson(row.sub_ids_json)),
    }));
    const conversions = conversionRows.map((row) => redactSecretFields(row));

    await batchInsertAdminLogs(c.env.DB, [
      {
        category: "privacy",
        entityType: "click_id",
        entityId: rawClickId.trim(),
        action: "dsar_export",
        status: 200,
        metadata: JSON.stringify({
          actor,
          resolvedClickIds: candidates,
          counts: { contexts: clickContexts.length, jobs: jobs.length, conversions: conversions.length },
        }),
      },
    ]);

    return c.json({
      ok: true,
      exportedAt: new Date().toISOString(),
      subject: { clickId: rawClickId.trim(), resolvedClickIds: candidates },
      data: { clickContexts, contextJobs: jobs, conversions },
    });
  } catch (e: unknown) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "export failed" }, 502);
  }
});
